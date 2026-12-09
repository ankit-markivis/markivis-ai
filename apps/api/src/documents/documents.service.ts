import { createHash } from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import { BadRequestException, ForbiddenException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { DOCUMENT_TYPES, type DocumentSearchHit, type DocumentView } from '@companyai/shared';
import { Prisma } from '@companyai/database';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../auth/auth.types';
import { RateLimiter } from '../http/rate-limit';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { DocumentSearch } from './document-search';
import { DocumentStorage } from './document-storage';
import { chunk, detectType, extract } from './extract';

export interface UploadedFile {
  originalname: string;
  buffer: Buffer;
  size: number;
}

const include = { uploadedBy: { select: { id: true, name: true } } } satisfies Prisma.DocumentInclude;
type Row = Prisma.DocumentGetPayload<{ include: typeof include }>;

/** File name shown to users: no folders, no control characters, at most 200 characters. multer hands it over as latin1. */
export function cleanTitle(raw: string): string {
  const bytes = Buffer.from(raw, 'latin1');
  const name = isUtf8(bytes) ? bytes.toString('utf8') : raw;
  return (name.split(/[\\/]/).pop() ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(-200) || 'document';
}

@Injectable()
export class DocumentsService {
  private readonly uploads = new RateLimiter(20); // uploads per minute per user

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly projects: ProjectAccessService,
    private readonly storage: DocumentStorage,
    private readonly search: DocumentSearch,
  ) {}

  async list(actor: AuthUser, projectId: string): Promise<DocumentView[]> {
    const { access } = await this.projects.require(actor, projectId);
    const [rows, model] = await Promise.all([
      this.prisma.db.document.findMany({ where: { organizationId: actor.organizationId, projectId, deletedAt: null }, include, orderBy: { createdAt: 'desc' } }),
      this.search.embeddingModel(actor.organizationId, projectId),
    ]);
    const embedded = model
      ? await this.prisma.db.documentChunk.groupBy({ by: ['documentId'], where: { projectId, embeddingModel: model.modelId }, _count: true })
      : [];
    const counts = new Map(embedded.map((e) => [e.documentId, e._count]));
    return rows.map((d) => this.view(actor, d, access.canEdit, counts.get(d.id) ?? 0));
  }

  /**
   * Stores the file, then reads it. A file of the wrong type is refused (400) and nothing is kept;
   * a file that cannot be read is kept as FAILED with the reason, so the uploader sees why.
   */
  async upload(actor: AuthUser, projectId: string, file: UploadedFile | undefined): Promise<DocumentView> {
    const { access } = await this.projects.require(actor, projectId);
    if (!file?.size) throw new BadRequestException('Choose a file to upload');
    if (!this.uploads.allow(actor.id)) throw new HttpException('Too many uploads. Please wait a minute.', HttpStatus.TOO_MANY_REQUESTS);
    const title = cleanTitle(file.originalname);
    const type = detectType(title, file.buffer);
    if (!type) throw new BadRequestException('Only PDF, Word (.docx), Excel (.xlsx), text, Markdown and CSV files are accepted, and the content must match the file type');

    const key = await this.storage.put(file.buffer);
    let doc: Row;
    try {
      doc = await this.prisma.db.$transaction(async (tx) => {
        const d = await tx.document.create({
          data: {
            organizationId: actor.organizationId,
            projectId,
            uploadedById: actor.id,
            title,
            mimeType: DOCUMENT_TYPES[type],
            sizeBytes: file.size,
            storageKey: key,
            sha256: createHash('sha256').update(file.buffer).digest('hex'),
          },
          include,
        });
        await this.audit.log({ action: 'document.uploaded', actor, target: { type: 'document', id: d.id }, detail: { projectId, type, sizeBytes: file.size } }, tx);
        return d;
      });
    } catch (e) {
      await this.storage.remove(key);
      throw e;
    }

    try {
      const chunks = chunk(await extract(type, file.buffer));
      doc = await this.prisma.db.$transaction(async (tx) => {
        await tx.documentChunk.createMany({
          data: chunks.map((c) => ({ organizationId: actor.organizationId, projectId, documentId: doc.id, position: c.position, content: c.text, location: c.location })),
        });
        return tx.document.update({ where: { id: doc.id }, data: { status: 'READY', chunkCount: chunks.length }, include });
      });
      void this.search.backfill(actor.organizationId);
    } catch (e) {
      const reason = e instanceof Error && !(e instanceof Prisma.PrismaClientKnownRequestError) ? e.message.slice(0, 300) : 'The file could not be read';
      doc = await this.prisma.db.document.update({ where: { id: doc.id }, data: { status: 'FAILED', error: reason }, include });
    }
    return this.view(actor, doc, access.canEdit, 0);
  }

  /** The file to send back; 404 unless the caller can access the document's project. */
  async file(actor: AuthUser, id: string) {
    const d = await this.load(actor, id);
    return { stream: await this.storage.stream(d.doc.storageKey), title: d.doc.title, mimeType: d.doc.mimeType, size: d.doc.sizeBytes };
  }

  async remove(actor: AuthUser, id: string): Promise<void> {
    const { doc, canEdit } = await this.load(actor, id);
    if (!this.canDelete(actor, doc, canEdit)) throw new ForbiddenException('Only the uploader or a project admin can delete this document');
    await this.prisma.db.$transaction(async (tx) => {
      await tx.documentChunk.deleteMany({ where: { documentId: id } });
      await tx.document.update({ where: { id }, data: { deletedAt: new Date() } });
      await this.audit.log({ action: 'document.deleted', actor, target: { type: 'document', id }, detail: { projectId: doc.projectId } }, tx);
    });
    await this.storage.remove(doc.storageKey);
  }

  async searchProject(actor: AuthUser, projectId: string, q: string): Promise<DocumentSearchHit[]> {
    await this.projects.require(actor, projectId);
    const hits = await this.search.search(actor.organizationId, [projectId], q, 10);
    return hits.map((h) => ({ documentId: h.documentId, title: h.title, location: h.location, snippet: snippet(h.content, q), match: h.match }));
  }

  // ---- internals ----

  private async load(actor: AuthUser, id: string) {
    const doc = await this.prisma.db.document.findFirst({ where: { id, organizationId: actor.organizationId, deletedAt: null }, include });
    if (!doc) throw new NotFoundException('Document not found');
    const { access } = await this.projects.require(actor, doc.projectId).catch(() => Promise.reject(new NotFoundException('Document not found')));
    return { doc, canEdit: access.canEdit };
  }

  private canDelete(actor: AuthUser, d: Row, canEditProject: boolean) {
    return d.uploadedById === actor.id || canEditProject;
  }

  private view(actor: AuthUser, d: Row, canEditProject: boolean, embeddedCount: number): DocumentView {
    return {
      id: d.id,
      title: d.title,
      mimeType: d.mimeType,
      sizeBytes: d.sizeBytes,
      status: d.status,
      error: d.error,
      chunkCount: d.chunkCount,
      embeddedCount,
      uploadedBy: d.uploadedBy,
      createdAt: d.createdAt.toISOString(),
      canDelete: this.canDelete(actor, d, canEditProject),
    };
  }
}

/** About 300 characters around the first query word found, else the start. */
export function snippet(content: string, q: string): string {
  const words = q.toLowerCase().split(/\W+/).filter((w) => w.length > 2);
  const lower = content.toLowerCase();
  const at = Math.min(...words.map((w) => lower.indexOf(w)).filter((i) => i >= 0), Infinity);
  const start = Number.isFinite(at) ? Math.max(0, at - 100) : 0;
  return `${start > 0 ? '…' : ''}${content.slice(start, start + 300).trim()}${start + 300 < content.length ? '…' : ''}`;
}
