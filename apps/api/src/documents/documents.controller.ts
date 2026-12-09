import { createReadStream } from 'node:fs';
import { Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { documentSearchSchema, MAX_DOCUMENT_BYTES } from '@companyai/shared';
import { AuthUser } from '../auth/auth.types';
import { CurrentUser, RequirePermission } from '../auth/decorators';
import { ZodPipe } from '../http/zod.pipe';
import { DocumentsService, type UploadedFile as File } from './documents.service';

const uuid = new ParseUUIDPipe();

/** Project documents. Every route checks project access through ProjectAccessService (404 when it is missing). */
@Controller()
export class DocumentsController {
  constructor(private readonly documents: DocumentsService) {}

  @Get('projects/:projectId/documents')
  list(@CurrentUser() actor: AuthUser, @Param('projectId', uuid) projectId: string) {
    return this.documents.list(actor, projectId);
  }

  /** multipart/form-data with one `file` field. Over the size limit: 413. */
  @Post('projects/:projectId/documents')
  @RequirePermission('documents.upload')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_DOCUMENT_BYTES, files: 1, fields: 0, parts: 2 } }))
  upload(@CurrentUser() actor: AuthUser, @Param('projectId', uuid) projectId: string, @UploadedFile() file: File | undefined) {
    return this.documents.upload(actor, projectId, file);
  }

  @Get('projects/:projectId/documents/search')
  search(@CurrentUser() actor: AuthUser, @Param('projectId', uuid) projectId: string, @Query(new ZodPipe(documentSearchSchema)) query: { q: string }) {
    return this.documents.searchProject(actor, projectId, query.q);
  }

  /** Always a download (attachment), never rendered inline by the browser. */
  @Get('documents/:id/file')
  async download(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string) {
    const f = await this.documents.file(actor, id);
    const ascii = f.title.replace(/[^\x20-\x7e]|["\\]/g, '_');
    return new StreamableFile(createReadStream(f.path), {
      type: f.mimeType,
      length: f.size,
      disposition: `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(f.title)}`,
    });
  }

  @Delete('documents/:id')
  @HttpCode(204)
  remove(@CurrentUser() actor: AuthUser, @Param('id', uuid) id: string) {
    return this.documents.remove(actor, id);
  }
}
