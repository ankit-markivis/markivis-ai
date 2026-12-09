'use client';

import type { AgentDetail, ChatMessageView, RouteReason, CreativeJobView, ChatModelOption, ConversationDetail, ConversationSummary, ProjectSummary } from '@companyai/shared';
import { BookOpenCheck, MessageSquare, Plus, RefreshCw, RotateCcw, Search, Send, Sparkles, Square, ThumbsDown, ThumbsUp, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Button } from '../ui/button';
import { Alert, inputClass, Select } from '../ui/field';
import { CopyButton, Markdown } from './markdown';

const STATUS_NOTE: Partial<Record<ChatMessageView['status'], string>> = { STOPPED: 'Stopped', FAILED: 'Failed' };
/** Why a model answered, in words (the API sends a code). */
const ROUTE_NOTE: Record<RouteReason, string> = {
  chosen: 'the model you chose',
  agent: "the agent's model",
  short: 'short question, fast model',
  long: 'long request, advanced model',
  default: 'default model',
};

function Message({ m, conversationId, onChange, onAskAgain }: { m: ChatMessageView; conversationId: string; onChange: (m: ChatMessageView) => void; onAskAgain?: () => void }) {
  const note = STATUS_NOTE[m.status];
  const rate = (r: 'up' | 'down') => api.messageFeedback(conversationId, m.id, m.feedback === r ? null : r).then(onChange, () => undefined);
  return (
    <div className={cn('flex flex-col', m.role === 'user' ? 'items-end' : 'items-start')}>
      {m.role === 'user' ? (
        <p className="max-w-[85%] rounded-2xl bg-accent px-3.5 py-2 text-[13px] leading-relaxed whitespace-pre-wrap text-accent-fg">{m.content}</p>
      ) : (
        <div className="max-w-[85%] min-w-0 rounded-2xl border border-line bg-surface px-3.5 py-2 text-[13px] leading-relaxed">
          {m.content ? <Markdown text={m.content} /> : m.status === 'STREAMING' ? '…' : ''}
        </div>
      )}
      {m.role === 'assistant' && m.status !== 'STREAMING' && m.content && (
        <div className="mt-1 flex items-center gap-0.5" aria-label="Answer actions" role="group">
          <CopyButton text={m.content} label="Copy answer" />
          <button type="button" aria-label="Good answer" aria-pressed={m.feedback === 'up'} onClick={() => rate('up')} className={cn('rounded px-1 py-0.5 hover:text-fg', m.feedback === 'up' ? 'text-accent' : 'text-muted')}>
            <ThumbsUp className="size-3.5" aria-hidden />
          </button>
          <button type="button" aria-label="Bad answer" aria-pressed={m.feedback === 'down'} onClick={() => rate('down')} className={cn('rounded px-1 py-0.5 hover:text-fg', m.feedback === 'down' ? 'text-accent' : 'text-muted')}>
            <ThumbsDown className="size-3.5" aria-hidden />
          </button>
          {onAskAgain && (
            <button type="button" onClick={onAskAgain} className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-[11px] text-muted hover:text-fg">
              <RotateCcw className="size-3.5" aria-hidden /> Ask again
            </button>
          )}
          {m.model && m.routeReason && (
            <span className="ml-2 text-[11px] text-muted" title="Why this model answered">
              {m.model} · {ROUTE_NOTE[m.routeReason]}
            </span>
          )}
        </div>
      )}
      {m.citations.length > 0 && (
        <ol aria-label="Sources" className="mt-1.5 max-w-[85%] space-y-0.5 text-[11px] text-muted">
          {m.citations.map((c) => (
            <li key={c.n}>
              [{c.n}]{' '}
              <a href={`/api/documents/${c.documentId}/file`} download className="underline hover:text-fg">{c.title}</a>
              {c.location && ` · ${c.location}`}
            </li>
          ))}
        </ol>
      )}
      {m.proposal && <ProposalCard m={m} conversationId={conversationId} onChange={onChange} />}
      {note && (
        <span className={cn('mt-1 text-[11px]', m.status === 'FAILED' ? 'text-danger' : 'text-muted')}>
          {note}
          {m.error && `: ${m.error}`}
        </span>
      )}
    </div>
  );
}

/** An image the agent wants to make. Nothing runs until the user approves it. */
function ProposalCard({ m, conversationId, onChange }: { m: ChatMessageView; conversationId: string; onChange: (m: ChatMessageView) => void }) {
  const p = m.proposal!;
  const [job, setJob] = useState<CreativeJobView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  useEffect(() => {
    if (!p.jobId) return;
    let stop = false;
    const tick = async () => {
      const j = await api.creativeJob(p.jobId!).catch(() => null);
      if (stop) return;
      setJob(j);
      if (j && (j.status === "QUEUED" || j.status === "RUNNING")) setTimeout(tick, 1500);
    };
    void tick();
    return () => void (stop = true);
  }, [p.jobId]);

  async function decide(decision: "approve" | "reject") {
    setWorking(true);
    setError(null);
    try {
      onChange(await api.decideProposal(conversationId, m.id, decision));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setWorking(false);
    }
  }

  return (
    <div className="mt-1.5 w-full max-w-[85%] space-y-2 rounded-xl border border-line bg-surface p-3 text-[13px]" aria-label="Image proposal">
      <p className="text-xs font-semibold text-muted">The agent wants to make an image ({p.aspectRatio})</p>
      <p className="whitespace-pre-wrap">{p.prompt}</p>
      {p.status === "PENDING" && (
        <div className="flex gap-2">
          <Button size="sm" disabled={working} onClick={() => decide("approve")}>
            Approve and generate
          </Button>
          <Button size="sm" variant="outline" disabled={working} onClick={() => decide("reject")}>
            Reject
          </Button>
        </div>
      )}
      {p.status === "REJECTED" && <p className="text-xs text-muted">Rejected. Nothing was generated.</p>}
      {p.status === "APPROVED" &&
        (job?.resultAssetId ? (
          <Link href="/studio" className="block">
            <img src={api.assetUrl(job.resultAssetId)} alt={p.prompt} className="max-h-72 rounded-lg border border-line" />
          </Link>
        ) : (
          <p role="status" className={cn("text-xs", job?.status === "FAILED" ? "text-danger" : "text-muted")}>
            {job?.status === "FAILED" ? `Generation failed${job.error ? `: ${job.error}` : ""}` : job?.status === "CANCELLED" ? "Cancelled." : "Generating… it will also appear in Creative Studio."}
          </p>
        ))}
      {error && <Alert>{error}</Alert>}
    </div>
  );
}

/** Which guideline versions this chat uses, and a refresh when newer ones are published. */
function ContextBar({ c, busy, onRefresh }: { c: ConversationDetail; busy: boolean; onRefresh: () => void }) {
  const { pinned, stale, notes } = c.context;
  return (
    <div className="space-y-2">
      <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted" aria-label="Guidelines in use">
        <BookOpenCheck className="size-3.5" aria-hidden />
        {pinned.length ? pinned.map((g) => `${g.title} v${g.version}`).join(' · ') : 'Platform rules only (no published guidelines apply)'}
      </p>
      {stale && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-accent/40 bg-accent/10 px-3 py-2 text-xs">
          <span>Newer guidelines were published since this chat started. Answers still follow the versions above.</span>
          <Button size="sm" variant="outline" disabled={busy} onClick={onRefresh}>
            <RefreshCw aria-hidden /> Use latest
          </Button>
        </div>
      )}
      {notes.map((n) => (
        <p key={n} className="text-xs text-muted">{n}</p>
      ))}
    </div>
  );
}

export function ChatWorkspace({ agentId, projectId, canManageModels }: { agentId: string | null; projectId: string | null; canManageModels: boolean }) {
  const router = useRouter();
  const [models, setModels] = useState<ChatModelOption[] | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [agent, setAgent] = useState<AgentDetail | null>(null);
  const [list, setList] = useState<ConversationSummary[]>([]);
  const [conv, setConv] = useState<ConversationDetail | null>(null);
  const [setup, setSetup] = useState({ projectId: projectId ?? '', modelId: '', instructions: '' });
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [streaming, setStreaming] = useState<AbortController | null>(null);
  const [error, setError] = useState<string | null>(null);
  const end = useRef<HTMLDivElement>(null);

  const [query, setQuery] = useState('');
  const refreshList = useCallback(() => api.conversations(query.trim() || undefined).then(setList, () => undefined), [query]);
  useEffect(() => {
    api.projects().then(setProjects, () => undefined);
  }, []);
  // A project may approve only some models: offer just those, and drop a pick that is no longer offered.
  useEffect(() => {
    api.chatModels(setup.projectId || undefined).then(
      (list) => {
        setModels(list);
        setSetup((s) => (s.modelId && !list.some((m) => m.id === s.modelId) ? { ...s, modelId: '' } : s));
      },
      (e: Error) => setError(e.message),
    );
  }, [setup.projectId]);
  useEffect(() => {
    const t = setTimeout(() => void refreshList(), 250); // debounce typing in the search box
    return () => clearTimeout(t);
  }, [refreshList]);
  useEffect(() => {
    if (agentId) api.agent(agentId).then(setAgent, (e: Error) => setError(e.message));
  }, [agentId]);
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [conv]);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const patchMessages = (fn: (m: ChatMessageView[]) => ChatMessageView[]) => setConv((c) => c && { ...c, messages: fn(c.messages) });

  function newChat() {
    setConv(null);
    setError(null);
    if (agentId || projectId) router.replace('/chat');
    setAgent(null);
  }

  /** Sends the draft, or `again` (the last question, re-asked as a new message; the earlier answer stays). */
  function send(e?: FormEvent, again?: string) {
    e?.preventDefault();
    const content = (again ?? draft).trim();
    if (!content || busy || streaming) return;
    void run(async () => {
      let c = conv;
      if (!c) {
        c = await api.createConversation({
          agentId: agent?.id ?? null,
          projectId: setup.projectId || null,
          modelId: setup.modelId || null,
          instructions: setup.instructions.trim() || null,
        });
        setConv(c);
      }
      const id = c.id;
      const abort = new AbortController();
      setStreaming(abort);
      if (!again) setDraft('');
      try {
        await api.sendChatMessage(id, content, abort.signal, (ev) => {
          if (ev.type === 'start') patchMessages((m) => [...m, ev.userMessage, { ...ev.userMessage, id: ev.assistantMessageId, role: 'assistant', content: '', status: 'STREAMING' }]);
          else if (ev.type === 'delta') patchMessages((m) => m.map((x, i) => (i === m.length - 1 ? { ...x, content: x.content + ev.text } : x)));
          else if (ev.type === 'done') patchMessages((m) => m.map((x) => (x.id === ev.message.id ? ev.message : x)));
        });
      } catch (err) {
        if (!abort.signal.aborted) {
          if (!again) setDraft(content);
          throw err;
        }
      } finally {
        setStreaming(null);
      }
      // Reload after Stop (the server saved what was written) and after the first answer (the server set the title).
      if (abort.signal.aborted || c.messages.length === 0) setConv(await api.conversation(id));
      await refreshList();
    });
  }

  /** Asks the server to stop (it saves what was written), then closes the stream. */
  async function stop() {
    if (conv) await api.stopChat(conv.id).catch(() => undefined);
    streaming?.abort();
  }

  const remove = () =>
    conv &&
    run(async () => {
      await api.deleteConversation(conv.id);
      setConv(null);
      await refreshList();
    });

  const noModel = models !== null && models.length === 0;
  const ready = !noModel && models !== null && !(conv?.agent && conv.context.notes.some((n) => n.includes('no longer shared')));
  return (
    <div className="flex h-[calc(100dvh-49px)] md:h-dvh">
      <aside aria-label="Conversations" className="hidden w-64 shrink-0 flex-col border-r border-line lg:flex">
        <div className="p-3">
          <Button variant="outline" className="w-full" onClick={newChat} disabled={!!streaming}>
            <Plus aria-hidden /> New chat
          </Button>
        </div>
        <div className="relative px-3 pb-2">
          <Search className="pointer-events-none absolute top-2.5 left-5.5 size-3.5 text-muted" aria-hidden />
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search chats" aria-label="Search chats" maxLength={200} className={cn(inputClass, 'h-8 pl-7 text-xs')} />
        </div>
        {query.trim() && list.length === 0 && <p className="px-4 text-xs text-muted">No chats match.</p>}
        <ul className="flex-1 space-y-0.5 overflow-y-auto px-2 pb-3">
          {list.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                disabled={!!streaming}
                onClick={() => run(async () => setConv(await api.conversation(c.id)))}
                aria-current={conv?.id === c.id}
                className={cn('w-full rounded-md px-2.5 py-1.5 text-left hover:bg-surface-2', conv?.id === c.id && 'bg-surface-2')}
              >
                <span className={cn('block truncate text-[13px]', conv?.id === c.id ? 'font-medium' : 'text-muted')}>{c.title}</span>
                {(c.project || c.agent) && <span className="block truncate text-[11px] text-muted">{[c.agent?.name, c.project?.name].filter(Boolean).join(' · ')}</span>}
              </button>
            </li>
          ))}
        </ul>
      </aside>

      <section className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-start justify-between gap-3 border-b border-line px-6 py-4 md:px-8">
          <div className="min-w-0">
            <h1 className="truncate text-lg font-semibold tracking-tight">{conv?.title ?? (agent ? agent.name : 'Chat')}</h1>
            <p className="mt-0.5 text-xs text-muted">
              {conv
                ? [conv.model?.label, conv.agent && `Agent: ${conv.agent.name}`, conv.project && `Project: ${conv.project.name}`].filter(Boolean).join(' · ')
                : 'Answers follow your company, department and project guidelines.'}
            </p>
          </div>
          {conv && (
            <Button size="sm" variant="ghost" onClick={remove} disabled={busy || !!streaming} aria-label="Delete conversation">
              <Trash2 aria-hidden />
            </Button>
          )}
        </header>

        <div className="flex-1 overflow-y-auto px-6 py-6 md:px-8">
          <div className="mx-auto max-w-3xl space-y-4">
            {noModel && (
              <Alert>
                No chat model is set up yet.{' '}
                {canManageModels ? <Link href="/admin/models" className="underline">Add one under Models</Link> : 'Ask a Super Admin to add one under Models.'}
              </Alert>
            )}
            {conv ? (
              <>
                <ContextBar c={conv} busy={busy} onRefresh={() => run(async () => setConv(await api.refreshChatContext(conv.id)))} />
                {conv.instructions && <p className="rounded-lg border border-line px-3 py-2 text-xs text-muted">Task instructions: {conv.instructions}</p>}
                {conv.messages.map((m, i) => (
                  <Message
                    key={m.id}
                    m={m}
                    conversationId={conv.id}
                    onChange={(next) => patchMessages((all) => all.map((x) => (x.id === next.id ? next : x)))}
                    onAskAgain={i === conv.messages.length - 1 && conv.messages[i - 1]?.role === 'user' && !streaming && !busy ? () => send(undefined, conv.messages[i - 1].content) : undefined}
                  />
                ))}
              </>
            ) : (
              <div className="grid gap-4 pt-2">
                <div className="text-center">
                  {agent ? <Sparkles className="mx-auto size-7 text-accent" aria-hidden /> : <MessageSquare className="mx-auto size-7 text-accent" aria-hidden />}
                  <p className="mt-3 text-[13px] text-muted">{agent ? agent.description ?? 'Chat with this agent.' : 'Start a new chat. Pick a project to use its guidelines.'}</p>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  {!agent && (
                    <div className="grid gap-1.5">
                      <label htmlFor="chat-project" className="text-[13px] font-medium">Project</label>
                      <Select id="chat-project" className="w-full" value={setup.projectId} onChange={(e) => setSetup({ ...setup, projectId: e.target.value })}>
                        <option value="">No project</option>
                        {projects.map((p) => (
                          <option key={p.id} value={p.id}>{p.name}</option>
                        ))}
                      </Select>
                    </div>
                  )}
                  <div className="grid gap-1.5">
                    <label htmlFor="chat-model" className="text-[13px] font-medium">Model</label>
                    <Select id="chat-model" className="w-full" value={setup.modelId} onChange={(e) => setSetup({ ...setup, modelId: e.target.value })}>
                      <option value="">{agent?.model ? `Agent's model (${agent.model.label})` : 'Automatic (best fit)'}</option>
                      {models?.map((m) => (
                        <option key={m.id} value={m.id}>{m.label}{m.isDefault ? ' (default)' : ''}</option>
                      ))}
                    </Select>
                  </div>
                </div>
                <div className="grid gap-1.5">
                  <label htmlFor="chat-instructions" className="text-[13px] font-medium">Task instructions <span className="font-normal text-muted">(optional)</span></label>
                  <textarea
                    id="chat-instructions"
                    rows={2}
                    maxLength={2000}
                    value={setup.instructions}
                    onChange={(e) => setSetup({ ...setup, instructions: e.target.value })}
                    placeholder="E.g. Answer in bullet points. These cannot override company guidelines."
                    className={cn(inputClass, 'h-auto resize-none py-2')}
                  />
                </div>
                {agent && agent.conversationStarters.length > 0 && (
                  <div className="grid gap-2">
                    {agent.conversationStarters.map((s) => (
                      <button key={s} type="button" disabled={!ready} onClick={() => setDraft(s)} className="rounded-lg border border-line px-3 py-2 text-left text-[13px] hover:bg-surface-2 disabled:opacity-50">
                        {s}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {error && <Alert>{error}</Alert>}
            <div ref={end} />
          </div>
        </div>

        <form onSubmit={send} aria-label="Send a message" className="border-t border-line px-6 py-4 md:px-8">
          <div className="mx-auto flex max-w-3xl items-end gap-2">
            <label htmlFor="chat-input" className="sr-only">Message</label>
            <textarea
              id="chat-input"
              rows={2}
              maxLength={8000}
              value={draft}
              disabled={!ready}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e: KeyboardEvent<HTMLTextAreaElement>) => {
                if (e.key === 'Enter' && !e.shiftKey) send(e);
              }}
              placeholder={ready ? 'Message… (Enter to send, Shift+Enter for a new line)' : 'Chat is not available'}
              className={cn(inputClass, 'h-auto resize-none py-2')}
            />
            {streaming ? (
              <Button type="button" variant="outline" onClick={stop} aria-label="Stop">
                <Square aria-hidden />
              </Button>
            ) : (
              <Button type="submit" disabled={!ready || busy || !draft.trim()} aria-label="Send">
                <Send aria-hidden />
              </Button>
            )}
          </div>
        </form>
      </section>
    </div>
  );
}
