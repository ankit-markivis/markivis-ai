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
  private async embed(organizationId: string, model: { id: string; provider: string; modelId: string }, inputs: string[]) {
    const r = await this.usage.track({ organizationId, userId: null, model, kind: 'EMBEDDING' }, async () => ({ vectors: await this.gateway.embed(model, inputs) }));
    return r.vectors;
  }

  /** The organization's embedding model: the oldest enabled model with the EMBEDDING capability. */
  embeddingModel(organizationId: string) {
    return this.prisma.db.aiModel.findFirst({ where: { organizationId, enabled: true, capabilities: { has: 'EMBEDDING' } }, orderBy: { createdAt: 'asc' } });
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

  /** Empty when no embedding model is set up, the provider is not connected, or embedding the query fails. */
  private async semantic({ organizationId, projectIds }: { organizationId: string; projectIds: string[] }, query: string, limit: number): Promise<Row[]> {
    const model = await this.embeddingModel(organizationId);
    if (!model || !this.gateway.isConnected(model.provider)) return [];
    let vector: number[];
    try {
      vector = normalize((await this.embed(organizationId, model, [query]))[0]);
    } catch (e) {
      this.log.warn(`query embedding failed, keyword search only: ${(e as Error).message}`);
      return [];
    }
    return this.prisma.db.$queryRaw<Row[]>`
      SELECT "chunkId", "documentId", title, location, content FROM (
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
   * Embeds chunks that have no vector from the current model, in the background (one run per organization at a time).
   * Started after uploads and searches, so it catches up once a model is added or changed.
   */
  async backfill(organizationId: string): Promise<void> {
    if (this.backfilling.has(organizationId)) return;
    this.backfilling.add(organizationId);
    try {
      const model = await this.embeddingModel(organizationId);
      if (!model || !this.gateway.isConnected(model.provider)) return;
      for (;;) {
        const rows = await this.prisma.db.documentChunk.findMany({
          where: { organizationId, document: { deletedAt: null, status: 'READY' }, OR: [{ embeddingModel: null }, { embeddingModel: { not: model.modelId } }] },
          select: { id: true, content: true },
          take: BATCH,
        });
        if (!rows.length) return;
        const vectors = await this.embed(organizationId, model, rows.map((r) => r.content));
        await this.prisma.db.$transaction(rows.map((r, i) => this.prisma.db.documentChunk.update({ where: { id: r.id }, data: { embedding: normalize(vectors[i]), embeddingModel: model.modelId } })));
      }
    } catch (e) {
      this.log.warn(`embedding backfill stopped: ${(e as Error).message}`);
    } finally {
      this.backfilling.delete(organizationId);
    }
  }
}
