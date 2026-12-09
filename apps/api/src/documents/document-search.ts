import { Injectable, Logger } from '@nestjs/common';
import { ModelGateway } from '../ai/model-gateway';
import { UsageService } from '../usage/usage.service';
import { PrismaService } from '../prisma/prisma.service';

export interface SearchHit {
  chunkId: string;
  documentId: string;
  title: string;
  location: string | null;
  content: string;
  match: 'keyword' | 'semantic' | 'both';
}
type Row = Omit<SearchHit, 'match'>;
type EmbeddingModel = { id: string; provider: string; modelId: string };

const BATCH = 32;
const RRF_K = 60;

export const normalize = (v: number[]) => {
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
};

/**
 * Retrieval over document chunks: PostgreSQL full-text search, plus vector similarity when an embedding model is set up,
 * merged by reciprocal rank fusion. Callers pass project ids from ProjectAccessService only, never from a request.
 * Vectors are real[] ranked in SQL (D10, Windows dev); a pgvector implementation of the same queries comes with the server.
 *
 * Embedding is per project: a project's text (and queries about it) go only to an embedding model that project approves.
 */
@Injectable()
export class DocumentSearch {
  private readonly log = new Logger('Documents');
  private readonly backfilling = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: ModelGateway,
    private readonly usage: UsageService,
  ) {}

  /** Embedding calls are background work: recorded without a user. */
  private async embed(organizationId: string, model: EmbeddingModel, inputs: string[]) {
    const r = await this.usage.track({ organizationId, userId: null, model, kind: 'EMBEDDING' }, async () => ({ vectors: await this.gateway.embed(model, inputs) }));
    return r.vectors;
  }

  /**
   * The embedding model each project's text may be sent to: the oldest enabled EMBEDDING model the project approves
   * (a project with an empty approved list approves every model). Null when it approves none: its text is then never
   * embedded and only keyword search works for it.
   */
  async embeddingModels(organizationId: string, projectIds: string[]) {
    const [models, projects] = await Promise.all([
      this.prisma.db.aiModel.findMany({ where: { organizationId, enabled: true, capabilities: { has: 'EMBEDDING' } }, orderBy: { createdAt: 'asc' } }),
      this.prisma.db.project.findMany({ where: { organizationId, id: { in: projectIds }, deletedAt: null }, select: { id: true, allowedModelIds: true } }),
    ]);
    return new Map(projects.map((p) => [p.id, models.find((m) => !p.allowedModelIds.length || p.allowedModelIds.includes(m.id)) ?? null]));
  }

  async embeddingModel(organizationId: string, projectId: string) {
    return (await this.embeddingModels(organizationId, [projectId])).get(projectId) ?? null;
  }

  async search(organizationId: string, projectIds: string[], query: string, limit = 8): Promise<SearchHit[]> {
    if (!projectIds.length || !query.trim()) return [];
    const scope = { organizationId, projectIds };
    const [keyword, semantic] = await Promise.all([this.keyword(scope, query, limit * 2), this.semantic(scope, query, limit * 2)]);
    void this.backfill(organizationId);

    const merged = new Map<string, { row: Row; score: number; k: boolean; s: boolean }>();
    const add = (rows: Row[], kind: 'k' | 's') =>
      rows.forEach((row, rank) => {
        const m = merged.get(row.chunkId) ?? { row, score: 0, k: false, s: false };
        m.score += 1 / (RRF_K + rank + 1);
        m[kind] = true;
        merged.set(row.chunkId, m);
      });
    add(keyword, 'k');
    add(semantic, 's');
    return [...merged.values()]
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((m) => ({ ...m.row, match: m.k && m.s ? 'both' : m.k ? 'keyword' : 'semantic' }));
  }

  /** Any query word may match (questions rarely share every word with the answer); chunks matching more and rarer words rank first. */
  private keyword({ organizationId, projectIds }: { organizationId: string; projectIds: string[] }, query: string, limit: number) {
    const words = (query.match(/[\p{L}\p{N}]+/gu) ?? []).slice(0, 30);
    if (!words.length) return Promise.resolve([]);
    return this.prisma.db.$queryRaw<Row[]>`
      SELECT c.id AS "chunkId", c.document_id AS "documentId", d.title, c.location, c.content
      FROM document_chunks c
      JOIN documents d ON d.id = c.document_id AND d.deleted_at IS NULL AND d.status = 'READY'
      CROSS JOIN to_tsquery('english', ${words.join(' | ')}) q
      WHERE c.organization_id = ${organizationId}::uuid AND c.project_id = ANY(${projectIds}::uuid[])
        AND to_tsvector('english', c.content) @@ q
      ORDER BY ts_rank_cd(to_tsvector('english', c.content), q) DESC, c.id
      LIMIT ${limit}`;
  }

  /**
   * Empty for projects with no usable embedding model or a provider that is not connected, and for a model whose query embedding fails.
   * Projects are grouped by their embedding model: the query is sent only to the model(s) of the projects it searches, and compared
   * only with chunks made by that same model.
   */
  private async semantic({ organizationId, projectIds }: { organizationId: string; projectIds: string[] }, query: string, limit: number): Promise<Row[]> {
    const groups = new Map<string, { model: EmbeddingModel; ids: string[] }>();
    for (const [projectId, model] of await this.embeddingModels(organizationId, projectIds)) {
      if (!model || !this.gateway.isConnected(model.provider)) continue;
      const g = groups.get(model.id) ?? { model, ids: [] };
      g.ids.push(projectId);
      groups.set(model.id, g);
    }
    const parts = await Promise.all([...groups.values()].map((g) => this.semanticGroup(organizationId, g.model, g.ids, query, limit)));
    return parts
      .flat()
      .sort((x, y) => y.score - x.score)
      .slice(0, limit)
      .map((r) => ({ chunkId: r.chunkId, documentId: r.documentId, title: r.title, location: r.location, content: r.content }));
  }

  private async semanticGroup(organizationId: string, model: EmbeddingModel, projectIds: string[], query: string, limit: number) {
    let vector: number[];
    try {
      vector = normalize((await this.embed(organizationId, model, [query]))[0]);
    } catch (e) {
      this.log.warn(`query embedding failed, keyword search only: ${(e as Error).message}`);
      return [];
    }
    return this.prisma.db.$queryRaw<(Row & { score: number })[]>`
      SELECT "chunkId", "documentId", title, location, content, score FROM (
        SELECT c.id AS "chunkId", c.document_id AS "documentId", d.title, c.location, c.content,
          (SELECT sum(a * b) FROM unnest(c.embedding, ${vector}::real[]) AS t(a, b)) AS score
        FROM document_chunks c
        JOIN documents d ON d.id = c.document_id AND d.deleted_at IS NULL AND d.status = 'READY'
        WHERE c.organization_id = ${organizationId}::uuid AND c.project_id = ANY(${projectIds}::uuid[])
          AND c.embedding_model = ${model.modelId}
      ) s
      WHERE score > 0.2
      ORDER BY score DESC, "chunkId"
      LIMIT ${limit}`;
  }

  /**
   * Embeds chunks that have no vector from their project's current embedding model, in the background (one run per organization at a time).
   * Works project by project: a restricted project's text goes only to a model that project approves, and never at all if it approves none.
   * Started after uploads and searches, so it catches up once a model is added, changed or approved.
   */
  async backfill(organizationId: string): Promise<void> {
    if (this.backfilling.has(organizationId)) return;
    this.backfilling.add(organizationId);
    try {
      const projects = await this.prisma.db.project.findMany({ where: { organizationId, deletedAt: null }, select: { id: true } });
      for (const [projectId, model] of await this.embeddingModels(organizationId, projects.map((p) => p.id))) {
        if (!model || !this.gateway.isConnected(model.provider)) continue;
        try {
          for (;;) {
            const rows = await this.prisma.db.documentChunk.findMany({
              where: { organizationId, projectId, document: { deletedAt: null, status: 'READY' }, OR: [{ embeddingModel: null }, { embeddingModel: { not: model.modelId } }] },
              select: { id: true, content: true },
              take: BATCH,
            });
            if (!rows.length) break;
            const vectors = await this.embed(organizationId, model, rows.map((r) => r.content));
            await this.prisma.db.$transaction(rows.map((r, i) => this.prisma.db.documentChunk.update({ where: { id: r.id }, data: { embedding: normalize(vectors[i]), embeddingModel: model.modelId } })));
          }
        } catch (e) {
          this.log.warn(`embedding backfill stopped for a project: ${(e as Error).message}`); // the other projects still run
        }
      }
    } catch (e) {
      this.log.warn(`embedding backfill stopped: ${(e as Error).message}`);
    } finally {
      this.backfilling.delete(organizationId);
    }
  }
}
