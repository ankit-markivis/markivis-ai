import type {
  DocumentSearchHit,
  DocumentView,
  ChatModelOption,
  ChatStreamEvent,
  ConversationDetail,
  ConversationSummary,
  CreateConversationInput,
  UpdateConversationInput,
  ConflictReport,
  CreateGuidelineInput,
  GuidelineDetail,
  GuidelineDiff,
  GuidelineSummary,
  GuidelineVersionDetail,
  ResolvedContext,
  SaveDraftInput,
  AdminActionResult,
  AdminAiStatus,
  AdminConversationDetail,
  AdminConversationSummary,
  AiModelView,
  ProviderStatus,
  CreateModelInput,
  UpdateModelInput,
  AgentDetail,
  AgentSummary,
  AgentVersionView,
  CreateAgentInput,
  ShareAgentInput,
  UpdateAgentInput,
  CreateProjectInput,
  CreateUserInput,
  ProjectDetail,
  ProjectRole,
  ProjectSummary,
  UpdateProjectInput,
  UpdateUserInput,
  UserSummary,
} from '@companyai/shared';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {
    super(describeError(status, body));
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, {
    ...init,
    headers: init?.body ? { 'content-type': 'application/json' } : undefined,
  });
  if (!res.ok) throw await failure(res);
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}

async function failure(res: Response): Promise<ApiError> {
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    /* not JSON */
  }
  return new ApiError(res.status, body);
}

/** Splits buffered Server-Sent Events text into complete events and the unfinished rest. */
export function parseSse(buffer: string): { events: ChatStreamEvent[]; rest: string } {
  const blocks = buffer.split('\n\n');
  const rest = blocks.pop() ?? '';
  return { events: blocks.filter((b) => b.startsWith('data: ')).map((b) => JSON.parse(b.slice(6)) as ChatStreamEvent), rest };
}

/** Sends a chat message and calls onEvent for each streamed event. Aborting the signal stops the answer. */
async function streamMessage(conversationId: string, content: string, signal: AbortSignal, onEvent: (e: ChatStreamEvent) => void) {
  const res = await fetch(`/api/chat/conversations/${conversationId}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content }), signal });
  if (!res.ok) throw await failure(res);
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    const parsed = parseSse(buffer + value);
    buffer = parsed.rest;
    parsed.events.forEach(onEvent);
  }
}

const json = (body: unknown) => ({ body: JSON.stringify(body) });

export const api = {
  login: (email: string, password: string) => call<void>('/auth/login', { method: 'POST', ...json({ email, password }) }),
  logout: () => call<void>('/auth/logout', { method: 'POST' }),
  changePassword: (currentPassword: string, newPassword: string) =>
    call<void>('/auth/password', { method: 'POST', ...json({ currentPassword, newPassword }) }),
  users: () => call<UserSummary[]>('/users'),
  departments: () => call<{ id: string; key: string; name: string }[]>('/departments'),
  createUser: (input: CreateUserInput) => call<UserSummary>('/users', { method: 'POST', ...json(input) }),
  updateUser: (id: string, patch: UpdateUserInput) => call<UserSummary>(`/users/${id}`, { method: 'PATCH', ...json(patch) }),
  projects: () => call<ProjectSummary[]>('/projects'),
  project: (id: string) => call<ProjectDetail>(`/projects/${id}`),
  createProject: (input: Partial<CreateProjectInput>) => call<ProjectDetail>('/projects', { method: 'POST', ...json(input) }),
  updateProject: (id: string, patch: UpdateProjectInput) => call<ProjectDetail>(`/projects/${id}`, { method: 'PATCH', ...json(patch) }),
  deleteProject: (id: string) => call<void>(`/projects/${id}`, { method: 'DELETE' }),
  setMember: (id: string, userId: string, role: ProjectRole) =>
    call<ProjectDetail>(`/projects/${id}/members/${userId}`, { method: 'PUT', ...json({ role }) }),
  removeMember: (id: string, userId: string) => call<void>(`/projects/${id}/members/${userId}`, { method: 'DELETE' }),
  guidelines: () => call<GuidelineSummary[]>('/guidelines'),
  guideline: (id: string) => call<GuidelineDetail>(`/guidelines/${id}`),
  createGuideline: (input: Partial<CreateGuidelineInput>) => call<GuidelineDetail>('/guidelines', { method: 'POST', ...json(input) }),
  guidelineVersion: (id: string, version: number) => call<GuidelineVersionDetail>(`/guidelines/${id}/versions/${version}`),
  guidelineDiff: (id: string, from: number, to: number) => call<GuidelineDiff>(`/guidelines/${id}/diff?from=${from}&to=${to}`),
  saveGuidelineDraft: (id: string, input: SaveDraftInput) => call<GuidelineDetail>(`/guidelines/${id}/draft`, { method: 'PUT', ...json(input) }),
  discardGuidelineDraft: (id: string) => call<void>(`/guidelines/${id}/draft`, { method: 'DELETE' }),
  checkGuidelineDraft: (id: string) => call<ConflictReport>(`/guidelines/${id}/draft/check`),
  publishGuideline: (id: string) => call<GuidelineDetail>(`/guidelines/${id}/draft/publish`, { method: 'POST' }),
  resolveGuidelines: (projectId: string | null, departmentIds: string[]) =>
    call<ResolvedContext>(`/guidelines/resolve?${new URLSearchParams({ ...(projectId ? { projectId } : {}), ...(departmentIds.length ? { departmentIds: departmentIds.join(',') } : {}) })}`),
  models: () => call<AiModelView[]>('/models'),
  modelProviders: () => call<ProviderStatus[]>('/models/providers'),
  createModel: (input: CreateModelInput) => call<AiModelView>('/models', { method: 'POST', ...json(input) }),
  updateModel: (id: string, patch: UpdateModelInput) => call<AiModelView>(`/models/${id}`, { method: 'PATCH', ...json(patch) }),
  deleteModel: (id: string) => call<void>(`/models/${id}`, { method: 'DELETE' }),
  testModel: (id: string) => call<{ ok: true; reply: string }>(`/models/${id}/test`, { method: 'POST' }),
  adminAiStatus: () => call<AdminAiStatus>('/admin-ai/status'),
  adminConversations: () => call<AdminConversationSummary[]>('/admin-ai/conversations'),
  adminConversation: (id: string) => call<AdminConversationDetail>(`/admin-ai/conversations/${id}`),
  adminSend: (conversationId: string | null, content: string) =>
    call<AdminConversationDetail>(conversationId ? `/admin-ai/conversations/${conversationId}/messages` : '/admin-ai/conversations', { method: 'POST', ...json({ content }) }),
  adminConfirm: (actionId: string) => call<AdminActionResult>(`/admin-ai/actions/${actionId}/confirm`, { method: 'POST' }),
  adminReject: (actionId: string) => call<AdminActionResult>(`/admin-ai/actions/${actionId}/reject`, { method: 'POST' }),
  directory: () => call<{ id: string; name: string; email: string }[]>('/users/directory'),
  agents: () => call<AgentSummary[]>('/agents'),
  agent: (id: string) => call<AgentDetail>(`/agents/${id}`),
  createAgent: (input: CreateAgentInput) => call<AgentDetail>('/agents', { method: 'POST', ...json(input) }),
  updateAgent: (id: string, patch: UpdateAgentInput) => call<AgentDetail>(`/agents/${id}`, { method: 'PATCH', ...json(patch) }),
  deleteAgent: (id: string) => call<void>(`/agents/${id}`, { method: 'DELETE' }),
  agentVersions: (id: string) => call<AgentVersionView[]>(`/agents/${id}/versions`),
  restoreAgentVersion: (id: string, version: number) => call<AgentDetail>(`/agents/${id}/versions/${version}/restore`, { method: 'POST' }),
  shareAgent: (id: string, input: ShareAgentInput) => call<AgentDetail>(`/agents/${id}/shares`, { method: 'POST', ...json(input) }),
  chatModels: () => call<ChatModelOption[]>('/chat/models'),
  conversations: () => call<ConversationSummary[]>('/chat/conversations'),
  conversation: (id: string) => call<ConversationDetail>(`/chat/conversations/${id}`),
  createConversation: (input: Partial<CreateConversationInput>) => call<ConversationDetail>('/chat/conversations', { method: 'POST', ...json(input) }),
  updateConversation: (id: string, patch: UpdateConversationInput) => call<ConversationDetail>(`/chat/conversations/${id}`, { method: 'PATCH', ...json(patch) }),
  deleteConversation: (id: string) => call<void>(`/chat/conversations/${id}`, { method: 'DELETE' }),
  refreshChatContext: (id: string) => call<ConversationDetail>(`/chat/conversations/${id}/context/refresh`, { method: 'POST' }),
  sendChatMessage: streamMessage,
  documents: (projectId: string) => call<DocumentView[]>(`/projects/${projectId}/documents`),
  uploadDocument: async (projectId: string, file: File) => {
    const form = new FormData();
    form.append('file', file);
    const res = await fetch(`/api/projects/${projectId}/documents`, { method: 'POST', body: form });
    if (!res.ok) throw res.status === 413 ? new ApiError(413, { message: 'The file is larger than 20 MB' }) : await failure(res);
    return (await res.json()) as DocumentView;
  },
  deleteDocument: (id: string) => call<void>(`/documents/${id}`, { method: 'DELETE' }),
  searchDocuments: (projectId: string, q: string) => call<DocumentSearchHit[]>(`/projects/${projectId}/documents/search?${new URLSearchParams({ q })}`),
  stopChat: (id: string) => call<ConversationDetail>(`/chat/conversations/${id}/stop`, { method: 'POST' }),
  unshareAgent: (id: string, shareId: string) => call<AgentDetail>(`/agents/${id}/shares/${shareId}`, { method: 'DELETE' }),
};

/** Turns an error response into a short sentence for the user. */
export function describeError(status: number, body: unknown): string {
  const b = body as { message?: unknown; errors?: { path: string; message: string }[] } | null;
  if (b?.errors?.length) return b.errors.map((e) => (e.path ? `${e.path}: ${e.message}` : e.message)).join('. ');
  if (typeof b?.message === 'string') return b.message;
  if (status === 401) return 'Your session has expired. Please sign in again.';
  if (status === 403) return 'You do not have permission to do this.';
  if (status === 429) return 'Too many attempts. Please wait a minute.';
  return 'Something went wrong. Please try again.';
}
