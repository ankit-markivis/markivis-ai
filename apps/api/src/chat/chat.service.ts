import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@companyai/database';
import { ASPECT_RATIOS, type RouteReason } from '@companyai/shared';
import type {
  AspectRatio,
  ChatMessageView,
  ChatProposal,
  Citation,
  ChatModelOption,
  ChatStreamEvent,
  ConversationDetail,
  ConversationSummary,
  CreateConversationInput,
  PinnedGuideline,
  UpdateConversationInput,
} from '@companyai/shared';
import { AgentsService } from '../agents/agents.service';
import { ModelGateway, type ToolSpec } from '../ai/model-gateway';
import { notConnected } from '../ai/providers/common';
import { UsageService } from '../usage/usage.service';
import { CreativeService } from '../creative/creative.service';
import { z } from 'zod';
import { ModelsService } from '../ai/models.service';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../auth/auth.types';
import { DocumentSearch } from '../documents/document-search';
import { resolve } from '../guidelines/guideline-engine';
import { GuidelinesService, type PinnableLayer } from '../guidelines/guidelines.service';
import { RateLimiter } from '../http/rate-limit';
import { escapeLike, PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { buildSystemPrompt, HISTORY_MESSAGES, toChatMessages } from './chat-prompt';

const NEW_TITLE = 'New chat';
const STREAM_STALE_MS = 5 * 60_000; // a STREAMING message older than this was interrupted (e.g. API restart)

const include = {
  project: { select: { id: true, name: true, deletedAt: true } },
  agent: { select: { id: true, name: true } },
  model: { select: { id: true, label: true } },
  pins: { select: { guidelineVersionId: true } },
} satisfies Prisma.ConversationInclude;
type Row = Prisma.ConversationGetPayload<{ include: typeof include }>;

type MessageRow = Prisma.ChatMessageGetPayload<object>;
const messageView = (m: MessageRow): ChatMessageView => ({
  id: m.id,
  role: m.role === 'USER' ? 'user' : 'assistant',
  content: m.content,
  status: m.status === 'STREAMING' && Date.now() - m.updatedAt.getTime() > STREAM_STALE_MS ? 'FAILED' : m.status,
  model: m.model,
  error: m.status === 'STREAMING' && Date.now() - m.updatedAt.getTime() > STREAM_STALE_MS ? 'Interrupted' : m.error,
  citations: (m.citations as Citation[] | null) ?? [],
  proposal: (m.proposal as ChatProposal | null) ?? null,
  feedback: m.feedback === 'UP' ? 'up' : m.feedback === 'DOWN' ? 'down' : null,
  routeReason: (m.routeReason as RouteReason | null) ?? null,
  createdAt: m.createdAt.toISOString(),
});

/** The one tool an agent with image_generation gets in chat. It only proposes: the user approves before anything runs. */
const IMAGE_TOOL: ToolSpec = {
  name: 'generate_image',
  description:
    'Propose an image for the user to approve. Nothing is created until the user approves it in the chat. Use it only when the user asks for an image.',
  parameters: {
    type: 'object',
    properties: {
      prompt: { type: 'string', description: 'What the image shows, in one or two sentences' },
      aspectRatio: { type: 'string', enum: Object.keys(ASPECT_RATIOS) },
    },
    required: ['prompt'],
  },
};
const imageArgs = z.object({ prompt: z.string().trim().min(3).max(2000), aspectRatio: z.enum(Object.keys(ASPECT_RATIOS) as [AspectRatio, ...AspectRatio[]]).default('1:1') });
function parseArgs(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
/** The sources the answer actually refers to as [n]; ids, titles and locations only. */
const cited = (sources: { n: number; documentId: string; title: string; location: string | null }[], text: string): Prisma.InputJsonValue | typeof Prisma.DbNull => {
  const used = sources.filter((s) => text.includes(`[${s.n}]`)).map(({ n, documentId, title, location }) => ({ n, documentId, title, location }));
  return used.length ? (used satisfies Citation[]) : Prisma.DbNull;
};
const pinView = (l: PinnableLayer): PinnedGuideline => ({ guidelineId: l.guidelineId, title: l.title, scope: l.scope, version: l.version });

/** Where SSE events go. The controller passes the HTTP response; tests can pass anything. */
export interface EventSink {
  start(): void;
  send(event: ChatStreamEvent): void;
  end(): void;
  onClose(fn: () => void): void;
}

@Injectable()
export class ChatService {
  private readonly log = new Logger('Chat');
  private readonly perUser = new RateLimiter(30); // messages per minute per user
  // shortcut: answers in progress live in this process's memory, so Stop must reach the same API instance; use pub/sub when the API runs on several instances.
  private readonly running = new Map<string, { abort: AbortController; saved: Promise<void> }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly gateway: ModelGateway,
    private readonly models: ModelsService,
    private readonly guidelines: GuidelinesService,
    private readonly projects: ProjectAccessService,
    private readonly agents: AgentsService,
    private readonly documents: DocumentSearch,
    private readonly usage: UsageService,
    private readonly creative: CreativeService,
  ) {}

  /** With a project id, only that project's approved models (404 unless the caller can access the project). */
  async modelOptions(actor: AuthUser, projectId?: string): Promise<ChatModelOption[]> {
    if (projectId) await this.projects.require(actor, projectId);
    return this.models.chatOptions(actor, projectId);
  }

  /** The user's own conversations; `q` matches the title or any message text (case-insensitive). */
  async list(actor: AuthUser, q?: string): Promise<ConversationSummary[]> {
    const allowed = await this.projects.allowedProjectIds(actor);
    const text = q ? { contains: escapeLike(q), mode: 'insensitive' as const } : undefined;
    const rows = await this.prisma.db.conversation.findMany({
      where: {
        organizationId: actor.organizationId,
        userId: actor.id,
        deletedAt: null,
        AND: [{ OR: [{ projectId: null }, { projectId: { in: allowed } }] }, ...(text ? [{ OR: [{ title: text }, { messages: { some: { content: text } } }] }] : [])],
      },
      include,
      orderBy: { updatedAt: 'desc' },
      take: 100,
    });
    return rows.map((c) => this.summary(c));
  }

  async create(actor: AuthUser, input: CreateConversationInput): Promise<ConversationDetail> {
    const agent = input.agentId ? await this.agents.runnable(actor, input.agentId) : null;
    if (input.projectId) await this.projects.require(actor, input.projectId);
    const projectId = input.projectId ?? (await this.agentProject(actor, agent));

    if (input.modelId && (await this.models.chatModel(actor, projectId, input.modelId))?.id !== input.modelId) {
      throw new BadRequestException('Choose an enabled chat model that is approved for this project');
    }
    const model = await this.models.chatModel(actor, projectId, input.modelId, agent?.modelId);
    if (!model) throw await this.models.noModelError(actor.organizationId, projectId);

    const layers = await this.guidelines.latestLayers(actor.organizationId, projectId, await this.departmentIds(actor));
    const id = await this.prisma.db.$transaction(async (tx) => {
      const c = await tx.conversation.create({
        data: {
          organizationId: actor.organizationId,
          userId: actor.id,
          projectId,
          agentId: agent?.id ?? null,
          modelId: input.modelId ?? agent?.modelId ?? null,
          title: agent?.name ?? NEW_TITLE,
          instructions: input.instructions,
        },
      });
      await tx.conversationGuideline.createMany({ data: layers.map((l) => ({ conversationId: c.id, guidelineVersionId: l.versionId })) });
      await this.audit.log(
        { action: 'chat.conversation_created', actor, target: { type: 'conversation', id: c.id }, detail: { projectId, agentId: agent?.id ?? null, modelId: model.id } },
        tx,
      );
      return c.id;
    });
    return this.get(actor, id);
  }

  async get(actor: AuthUser, id: string): Promise<ConversationDetail> {
    return this.detail(actor, await this.own(actor, id));
  }

  async update(actor: AuthUser, id: string, input: UpdateConversationInput): Promise<ConversationDetail> {
    const c = await this.own(actor, id);
    if (input.modelId && (await this.models.chatModel(actor, c.projectId, input.modelId))?.id !== input.modelId) {
      throw new BadRequestException('Choose an enabled chat model that is approved for this project');
    }
    await this.prisma.db.conversation.update({ where: { id }, data: input });
    return this.get(actor, id);
  }

  async remove(actor: AuthUser, id: string): Promise<void> {
    await this.own(actor, id);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.conversation.update({ where: { id }, data: { deletedAt: new Date() } });
      await this.audit.log({ action: 'chat.conversation_deleted', actor, target: { type: 'conversation', id } }, tx);
    });
  }

  /** Re-pins the conversation to the latest published guidelines. */
  async refreshContext(actor: AuthUser, id: string): Promise<ConversationDetail> {
    const c = await this.own(actor, id);
    const layers = await this.guidelines.latestLayers(actor.organizationId, c.projectId, await this.departmentIds(actor));
    await this.prisma.db.$transaction(async (tx) => {
      await tx.conversationGuideline.deleteMany({ where: { conversationId: id } });
      await tx.conversationGuideline.createMany({ data: layers.map((l) => ({ conversationId: id, guidelineVersionId: l.versionId })) });
      await this.audit.log({ action: 'chat.context_refreshed', actor, target: { type: 'conversation', id }, detail: { versions: layers.map((l) => l.versionId) } }, tx);
    });
    return this.get(actor, id);
  }

  /**
   * Sends a message and streams the answer. Every check happens before the stream starts (normal HTTP errors);
   * once streaming, problems arrive as an `error` event and the assistant message is saved as FAILED or STOPPED.
   */
  async send(actor: AuthUser, id: string, content: string, sink: EventSink): Promise<void> {
    const c = await this.own(actor, id);
    let agent: Awaited<ReturnType<AgentsService['runnable']>> | null = null;
    if (c.agentId) {
      agent = await this.agents.runnable(actor, c.agentId).catch(() => {
        throw new ForbiddenException('This agent is no longer shared with you');
      });
    }
    if (!this.perUser.allow(actor.id)) throw new HttpException('Too many messages. Please wait a minute.', HttpStatus.TOO_MANY_REQUESTS);
    await this.usage.assertWithinLimits(actor, 'CHAT', c.projectId);
    const busy = await this.prisma.db.chatMessage.findFirst({
      where: { conversationId: id, status: 'STREAMING', updatedAt: { gt: new Date(Date.now() - STREAM_STALE_MS) } },
    });
    if (busy) throw new ConflictException('An answer is still being written in this conversation');

    // Prompt: pinned guidelines (the versions this conversation uses), agent instructions, task instructions, recent history.
    const ctx = resolve(await this.guidelines.pinnedLayers(c.pins.map((p) => p.guidelineVersionId)));
    // Documents of the chat's project (access was re-checked by own()); an agent needs its document-search tool.
    const useDocs = !!c.projectId && (!agent || agent.tools.includes('project_documents'));
    const sources = useDocs ? (await this.documents.search(actor.organizationId, [c.projectId!], content, 5)).map((h, i) => ({ n: i + 1, ...h })) : [];
    // The model is chosen last: the rules use the message length and how many documents were found. Nothing is sent anywhere to decide.
    const routed = await this.models.routeChat(actor, c.projectId, { chosen: c.modelId, agent: agent?.modelId, chars: content.length, sources: sources.length });
    if (!routed) throw await this.models.noModelError(actor.organizationId, c.projectId);
    const { model, reason } = routed;
    if (!this.gateway.isConnected(model.provider)) throw notConnected(model.provider);
    const system = buildSystemPrompt({
      guidelines: ctx.text,
      project: c.project && { name: c.project.name },
      agent: agent && { name: agent.name, instructions: agent.instructions },
      task: c.instructions,
      documents: sources,
    });
    const history = (
      await this.prisma.db.chatMessage.findMany({
        where: { conversationId: id, status: { in: ['COMPLETE', 'STOPPED'] }, content: { not: '' } },
        orderBy: { createdAt: 'desc' },
        take: HISTORY_MESSAGES - 1,
        select: { role: true, content: true },
      })
    ).reverse();

    const [userMsg, assistant] = await this.prisma.db.$transaction(async (tx) => {
      const u = await tx.chatMessage.create({ data: { conversationId: id, role: 'USER', content } });
      const a = await tx.chatMessage.create({ data: { conversationId: id, role: 'ASSISTANT', content: '', status: 'STREAMING', model: model.modelId, routeReason: reason } });
      await tx.conversation.update({ where: { id }, data: { updatedAt: new Date(), ...(c.title === NEW_TITLE ? { title: content.slice(0, 60) } : {}) } });
      return [u, a];
    });

    const abort = new AbortController();
    let markSaved!: () => void;
    this.running.set(id, { abort, saved: new Promise<void>((r) => (markSaved = r)) });
    let finished = false;
    sink.onClose(() => {
      if (!finished) abort.abort();
    });
    sink.start();
    sink.send({ type: 'start', userMessage: messageView(userMsg), assistantMessageId: assistant.id });

    let text = '';
    let usage: { promptTokens: number; completionTokens: number } | null = null;
    let status: 'COMPLETE' | 'FAILED' | 'STOPPED' = 'COMPLETE';
    let failure: unknown;
    let proposal: ChatProposal | null = null;
    const started = performance.now();
    // Agents with the image tool answer in one piece so they can propose an image (only in project chats, for people with Creative Studio access).
    const offerImage =
      !!agent?.tools.includes('image_generation') && !!c.projectId && actor.permissions.includes('creative.use') && model.capabilities.includes('TOOLS');
    let error: string | null = null;
    try {
      const messages = toChatMessages(system, [...history, { role: 'USER', content }]);
      if (offerImage) {
        const res = await this.gateway.chat({ provider: model.provider, model: model.modelId, messages, tools: [IMAGE_TOOL] });
        usage = res.usage ?? null;
        const call = res.toolCalls.find((t) => t.name === 'generate_image');
        const args = call ? imageArgs.safeParse(parseArgs(call.arguments)) : null;
        if (args?.success) proposal = { tool: 'generate_image', prompt: args.data.prompt, aspectRatio: args.data.aspectRatio, status: 'PENDING', jobId: null };
        abort.signal.throwIfAborted();
        text = res.content ?? '';
        if (text) sink.send({ type: 'delta', text });
      } else {
        for await (const chunk of this.gateway.stream({ provider: model.provider, model: model.modelId, messages }, abort.signal)) {
          if ('delta' in chunk) {
            text += chunk.delta;
            sink.send({ type: 'delta', text: chunk.delta });
          } else usage = chunk.usage;
        }
      }
    } catch (e) {
      if (abort.signal.aborted) status = 'STOPPED';
      else {
        status = 'FAILED';
        failure = e;
        error = e instanceof HttpException ? e.message : 'The model failed to answer';
        if (!(e instanceof HttpException)) this.log.error(`stream failed in conversation ${id}`, e instanceof Error ? e.stack : undefined);
      }
    }
    finished = true;
    await this.usage.record(
      { organizationId: actor.organizationId, userId: actor.id, projectId: c.projectId, agentId: c.agentId, model, kind: 'CHAT' },
      { status: status === 'COMPLETE' ? 'SUCCESS' : status === 'STOPPED' ? 'CANCELLED' : 'FAILED', usage, latencyMs: performance.now() - started, error: failure },
    );
    const saved = await this.prisma.db.chatMessage
      .update({
        where: { id: assistant.id },
        data: {
          content: text,
          status,
          error,
          promptTokens: usage?.promptTokens,
          completionTokens: usage?.completionTokens,
          citations: cited(sources, text),
          proposal: proposal ? { ...proposal } : undefined,
        },
      })
      .finally(() => {
        this.running.delete(id);
        markSaved();
      });
    if (status === 'FAILED') sink.send({ type: 'error', message: error! });
    sink.send({ type: 'done', message: messageView(saved) });
    sink.end();
  }

  /** Approves (runs, with the approver's own permissions) or rejects an image the agent proposed. Each proposal is decided once. */
  async decideProposal(actor: AuthUser, id: string, messageId: string, decision: 'approve' | 'reject'): Promise<ChatMessageView> {
    const c = await this.own(actor, id);
    const m = await this.prisma.db.chatMessage.findFirst({ where: { id: messageId, conversationId: id } });
    const p = m?.proposal as ChatProposal | null | undefined;
    if (!m || !p) throw new NotFoundException('Proposal not found');
    if (decision === 'approve' && (!actor.permissions.includes('creative.use') || !c.projectId)) throw new ForbiddenException('You need Creative Studio access in a project chat to create images');
    const target = { type: 'chat_message', id: messageId };
    // Claim the decision atomically (a second click or tab gets 409), audited in the same transaction.
    await this.prisma.db.$transaction(async (tx) => {
      const claimed = await tx.chatMessage.updateMany({
        where: { id: messageId, proposal: { path: ['status'], equals: 'PENDING' } },
        data: { proposal: { ...p, status: decision === 'approve' ? 'APPROVED' : 'REJECTED' } },
      });
      if (!claimed.count) throw new ConflictException('This proposal was already decided');
      await this.audit.log({ action: `chat.proposal_${decision === 'approve' ? 'approved' : 'rejected'}`, actor, target, detail: { conversationId: id, tool: p.tool } }, tx);
    });
    if (decision === 'approve') {
      try {
        const job = await this.creative.generate(actor, { projectId: c.projectId!, modelId: null, prompt: p.prompt, negativePrompt: null, aspectRatio: p.aspectRatio, brand: { guidelines: true, campaign: null }, title: null }, c.agentId);
        await this.prisma.db.chatMessage.update({ where: { id: messageId }, data: { proposal: { ...p, status: 'APPROVED', jobId: job.id } } });
      } catch (e) {
        // The job did not start (limit, no model…): reopen the proposal so the user can try again. Only an approval without a job is reopened.
        await this.prisma.db.$transaction(async (tx) => {
          const reopened = await tx.chatMessage.updateMany({
            where: { id: messageId, AND: [{ proposal: { path: ['status'], equals: 'APPROVED' } }, { proposal: { path: ['jobId'], equals: Prisma.AnyNull } }] },
            data: { proposal: { ...p, status: 'PENDING' } },
          });
          if (reopened.count) await this.audit.log({ action: 'chat.proposal_reopened', actor, target, detail: { conversationId: id, tool: p.tool } }, tx);
        });
        throw e;
      }
    }
    return messageView(await this.prisma.db.chatMessage.findUniqueOrThrow({ where: { id: messageId } }));
  }

  /** Rates an assistant answer in the user's own conversation (null clears the rating). */
  async feedback(actor: AuthUser, id: string, messageId: string, rating: 'up' | 'down' | null): Promise<ChatMessageView> {
    await this.own(actor, id);
    const m = await this.prisma.db.chatMessage.findFirst({ where: { id: messageId, conversationId: id, role: 'ASSISTANT' } });
    if (!m) throw new NotFoundException('Answer not found');
    const feedback = rating === 'up' ? 'UP' : rating === 'down' ? 'DOWN' : null;
    return messageView(await this.prisma.db.chatMessage.update({ where: { id: messageId }, data: { feedback } }));
  }

  /** Stops the answer being written in this conversation (if any) and returns once what was written is saved. */
  async stop(actor: AuthUser, id: string): Promise<ConversationDetail> {
    await this.own(actor, id);
    const r = this.running.get(id);
    if (r) {
      r.abort.abort();
      await r.saved;
    }
    return this.get(actor, id);
  }

  // ---- internals ----

  /** 404 unless it is the caller's own, not deleted, and (for project chats) the caller can still access the project. */
  private async own(actor: AuthUser, id: string): Promise<Row> {
    const c = await this.prisma.db.conversation.findFirst({ where: { id, organizationId: actor.organizationId, userId: actor.id, deletedAt: null }, include });
    if (!c) throw new NotFoundException('Conversation not found');
    if (c.projectId) await this.projects.require(actor, c.projectId).catch(() => Promise.reject(new NotFoundException('Conversation not found')));
    return c;
  }

  /** An agent's project is used only with its project-guidelines tool, and only if the person chatting can access it. */
  private async agentProject(actor: AuthUser, agent: { projectId: string | null; tools: string[] } | null): Promise<string | null> {
    if (!agent?.projectId || !agent.tools.some((t) => t === 'project_guidelines' || t === 'project_documents')) return null;
    return this.projects.require(actor, agent.projectId).then(
      () => agent.projectId,
      () => null,
    );
  }

  private async departmentIds(actor: AuthUser): Promise<string[]> {
    const rows = await this.prisma.db.userDepartment.findMany({ where: { userId: actor.id, department: { deletedAt: null } }, select: { departmentId: true } });
    return rows.map((r) => r.departmentId);
  }

  private summary(c: Row): ConversationSummary {
    return { id: c.id, title: c.title, project: c.project && { id: c.project.id, name: c.project.name }, agent: c.agent, updatedAt: c.updatedAt.toISOString() };
  }

  private async detail(actor: AuthUser, c: Row): Promise<ConversationDetail> {
    const [messages, pinned, latest, model, agent] = await Promise.all([
      this.prisma.db.chatMessage.findMany({ where: { conversationId: c.id }, orderBy: { createdAt: 'asc' } }),
      this.guidelines.pinnedLayers(c.pins.map((p) => p.guidelineVersionId)),
      this.departmentIds(actor).then((d) => this.guidelines.latestLayers(actor.organizationId, c.projectId, d)),
      this.models.chatModel(actor, c.projectId, c.modelId),
      c.agentId ? this.agents.runnable(actor, c.agentId).catch(() => null) : null,
    ]);
    const notes: string[] = [];
    if (c.agentId && !agent) notes.push('This agent is no longer shared with you: you can read this conversation but not continue it.');
    if (agent?.projectId && agent.tools.some((t) => t === 'project_guidelines' || t === 'project_documents') && c.projectId !== agent.projectId) {
      notes.push("The agent's project guidelines and documents are not included because you cannot access that project.");
    }
    if (agent?.tools.includes('image_generation')) notes.push('Image generation is not active yet (Phase 7).');
    const key = (ls: PinnableLayer[]) => ls.map((l) => l.versionId).sort().join();
    return {
      ...this.summary(c),
      model: model && { id: model.id, label: model.label },
      instructions: c.instructions,
      messages: messages.map(messageView),
      context: { pinned: pinned.map(pinView), latest: latest.map(pinView), stale: key(pinned) !== key(latest), notes },
    };
  }
}
