import { z } from 'zod';

// ---- Roles and permissions: the single source for API checks, seed data and UI visibility ----

export const ROLE_KEYS = ['SUPER_ADMIN', 'PROJECT_ADMIN', 'TEAM_MEMBER'] as const;
export type RoleKey = (typeof ROLE_KEYS)[number];

export const PERMISSIONS = {
  'users.read': 'View users and their roles',
  'users.manage': 'Create users, change roles, status and departments',
  'admin_ai.use': 'Use the Super Admin AI control plane',
  'projects.manage': 'Create and configure any project',
  'guidelines.publish': 'Publish guideline versions',
  'guidelines.propose': 'Propose guideline changes',
  'models.manage': 'Configure the model registry',
  'analytics.read': 'View usage analytics',
  'audit.read': 'View audit logs',
  'chat.use': 'Use AI chat',
  'documents.upload': 'Upload documents to permitted projects',
  'creative.use': 'Use Creative Studio',
  'agents.create': 'Build agents and share them',
  'agents.manage': 'View and delete any agent in the organization (moderation)',
} as const;
export type PermissionKey = keyof typeof PERMISSIONS;

const ALL = Object.keys(PERMISSIONS) as PermissionKey[];

/** Default grants. Super Admin gets everything; project-level rights come from project membership (Phase 2). */
export const ROLE_PERMISSIONS: Record<RoleKey, readonly PermissionKey[]> = {
  SUPER_ADMIN: ALL,
  PROJECT_ADMIN: ['users.read', 'guidelines.propose', 'chat.use', 'documents.upload', 'creative.use', 'agents.create'],
  TEAM_MEMBER: ['chat.use', 'documents.upload', 'agents.create'],
};

export const DEFAULT_DEPARTMENTS = [
  { key: 'development', name: 'Development' },
  { key: 'design', name: 'Design' },
  { key: 'ui-ux', name: 'UI/UX' },
  { key: 'marketing', name: 'Marketing' },
  { key: 'sales', name: 'Sales' },
  { key: 'project-management', name: 'Project Management' },
  { key: 'management', name: 'Management' },
] as const;

// ---- Request schemas (validated in the API; reused by web forms) ----

const email = z.string().trim().toLowerCase().max(254).pipe(z.email());
// Upper bound stops an attacker from making Argon2 hash megabytes.
export const password = z.string().min(12, 'At least 12 characters').max(256);

export const loginSchema = z.object({ email, password: z.string().min(1).max(256) });
export type LoginInput = z.infer<typeof loginSchema>;

export const changePasswordSchema = z.object({ currentPassword: z.string().min(1).max(256), newPassword: password });

export const createUserSchema = z.object({
  email,
  name: z.string().trim().min(1).max(120),
  password,
  roles: z.array(z.enum(ROLE_KEYS)).min(1).max(3),
  departmentIds: z.array(z.uuid()).max(20).default([]),
});
export type CreateUserInput = z.infer<typeof createUserSchema>;

export const updateUserSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    status: z.enum(['ACTIVE', 'DISABLED']).optional(),
    roles: z.array(z.enum(ROLE_KEYS)).min(1).max(3).optional(),
    departmentIds: z.array(z.uuid()).max(20).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export type UpdateUserInput = z.infer<typeof updateUserSchema>;

// ---- Projects ----

export const PROJECT_KINDS = ['CLIENT', 'INTERNAL'] as const;
export const PROJECT_STATUSES = ['ACTIVE', 'ON_HOLD', 'COMPLETED', 'ARCHIVED'] as const;
export const PROJECT_ROLES = ['ADMIN', 'MEMBER'] as const;
export type ProjectKind = (typeof PROJECT_KINDS)[number];
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];
export type ProjectRole = (typeof PROJECT_ROLES)[number];

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((s) => s || null)
    .nullable();

export const createProjectSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    kind: z.enum(PROJECT_KINDS),
    clientName: optionalText(120).default(null),
    description: optionalText(4000).default(null),
    departmentIds: z.array(z.uuid()).max(20).default([]),
  })
  .refine((p) => p.kind === 'INTERNAL' || !!p.clientName, { message: 'Client projects need a client name', path: ['clientName'] });
export type CreateProjectInput = z.infer<typeof createProjectSchema>;

export const updateProjectSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    kind: z.enum(PROJECT_KINDS).optional(),
    clientName: optionalText(120).optional(),
    description: optionalText(4000).optional(),
    status: z.enum(PROJECT_STATUSES).optional(),
    departmentIds: z.array(z.uuid()).max(20).optional(),
    /** Models the project may use (chat and image). Empty = every model the user's role allows. Project managers only. */
    allowedModelIds: z.array(z.uuid()).max(100).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export type UpdateProjectInput = z.infer<typeof updateProjectSchema>;

export const setMemberSchema = z.object({ role: z.enum(PROJECT_ROLES) });

// ---- Agents ----

/** The only capabilities an agent can be given. Each is enforced with the RUNNER's permissions at run time. */
export const AGENT_TOOLS = {
  project_guidelines: { label: 'Project guidelines', description: "Loads the linked project's published guidelines", phase: 4, needsProject: true },
  project_documents: { label: 'Project document search', description: "Searches the linked project's documents the user can access", phase: 6, needsProject: true },
  image_generation: { label: 'Image generation', description: 'Creates images through Creative Studio (needs Creative Studio access)', phase: 7, needsProject: false },
} as const;
export type AgentToolKey = keyof typeof AGENT_TOOLS;
const toolKeys = Object.keys(AGENT_TOOLS) as [AgentToolKey, ...AgentToolKey[]];

const agentFields = {
  name: z.string().trim().min(2).max(80),
  description: optionalText(300),
  instructions: z.string().trim().min(10, 'Write at least a sentence of instructions').max(8000),
  conversationStarters: z.array(z.string().trim().min(1).max(200)).max(4),
  projectId: z.uuid().nullable(),
  tools: z.array(z.enum(toolKeys)).max(toolKeys.length),
  /** Registry model id (ai_models.id); null = the chat default. */
  modelId: z.uuid().nullable(),
};
const toolsNeedProject = (a: { tools?: AgentToolKey[]; projectId?: string | null }) =>
  !(a.tools ?? []).some((t) => AGENT_TOOLS[t].needsProject) || !!a.projectId;

export const createAgentSchema = z
  .object({ ...agentFields, description: agentFields.description.default(null), conversationStarters: agentFields.conversationStarters.default([]), projectId: agentFields.projectId.default(null), tools: agentFields.tools.default([]), modelId: agentFields.modelId.default(null) })
  .refine(toolsNeedProject, { message: 'Project tools need a linked project', path: ['projectId'] });
export type CreateAgentInput = z.infer<typeof createAgentSchema>;

/** Partial update; the API re-checks the tools/project rule against the merged result. */
export const updateAgentSchema = z
  .object(agentFields)
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export type UpdateAgentInput = z.infer<typeof updateAgentSchema>;

export const AGENT_SHARE_TARGETS = ['USER', 'PROJECT', 'DEPARTMENT'] as const;
export type AgentShareTarget = (typeof AGENT_SHARE_TARGETS)[number];
export type AgentSharePermission = 'USE' | 'EDIT';

export const shareAgentSchema = z
  .object({ targetType: z.enum(AGENT_SHARE_TARGETS), targetId: z.uuid(), permission: z.enum(['USE', 'EDIT']).default('USE') })
  .refine((s) => s.permission === 'USE' || s.targetType === 'USER', { message: 'Edit rights can only be given to people', path: ['permission'] });
export type ShareAgentInput = z.infer<typeof shareAgentSchema>;

// ---- Guidelines (Phase 4) ----

/** Strongest first. Platform policy (in code) sits above all of these; task rules (per request) below. */
export const GUIDELINE_SCOPES = ['GLOBAL', 'PROJECT', 'DEPARTMENT', 'PROJECT_DEPARTMENT'] as const;
export type GuidelineScope = (typeof GUIDELINE_SCOPES)[number];
export const RULE_STRENGTHS = ['STRICT', 'PREFERENCE'] as const;
export type RuleStrength = (typeof RULE_STRENGTHS)[number];
export type GuidelineVersionStatus = 'DRAFT' | 'PUBLISHED' | 'SUPERSEDED';

export const createGuidelineSchema = z
  .object({
    scope: z.enum(GUIDELINE_SCOPES),
    projectId: z.uuid().nullable().default(null),
    departmentId: z.uuid().nullable().default(null),
    title: z.string().trim().min(2).max(120),
  })
  .refine((g) => (g.scope === 'PROJECT' || g.scope === 'PROJECT_DEPARTMENT') === !!g.projectId, { message: 'Project guidelines need a project (and only they)', path: ['projectId'] })
  .refine((g) => (g.scope === 'DEPARTMENT' || g.scope === 'PROJECT_DEPARTMENT') === !!g.departmentId, { message: 'Department guidelines need a department (and only they)', path: ['departmentId'] });
export type CreateGuidelineInput = z.infer<typeof createGuidelineSchema>;

/** Topic keys are dotted lower-case paths, e.g. `brand.color.primary`. Same topic + different value = possible conflict. */
export const ruleSchema = z
  .object({
    section: z.string().trim().min(1).max(80),
    topic: z
      .string()
      .trim()
      .toLowerCase()
      .max(100)
      .regex(/^[a-z0-9_]+(\.[a-z0-9_-]+)*$/, 'Use a dotted key like brand.color.primary')
      .nullable()
      .default(null)
      .or(z.literal('').transform(() => null)),
    value: optionalText(500).default(null),
    strength: z.enum(RULE_STRENGTHS),
    statement: z.string().trim().min(1).max(2000),
  })
  .refine((r) => !r.topic || !!r.value, { message: 'A rule with a topic needs a value to compare', path: ['value'] });
export type RuleInput = z.infer<typeof ruleSchema>;

export const saveDraftSchema = z.object({ note: optionalText(300).default(null), rules: z.array(ruleSchema).max(200) });
export type SaveDraftInput = z.infer<typeof saveDraftSchema>;

export interface GuidelineRuleView {
  section: string;
  topic: string | null;
  value: string | null;
  strength: RuleStrength;
  statement: string;
}

export interface GuidelineAccess {
  /** Create and edit the draft. */
  canEdit: boolean;
  canPublish: boolean;
}

export interface GuidelineSummary {
  id: string;
  scope: GuidelineScope;
  title: string;
  project: { id: string; name: string } | null;
  department: { id: string; name: string } | null;
  published: { version: number; publishedAt: string } | null;
  /** Only reported to people who can edit. */
  hasDraft: boolean;
  access: GuidelineAccess;
  updatedAt: string;
}

export interface GuidelineVersionSummary {
  version: number;
  status: GuidelineVersionStatus;
  note: string | null;
  createdBy: string;
  createdAt: string;
  publishedBy: string | null;
  publishedAt: string | null;
  ruleCount: number;
}

export interface GuidelineDetail extends GuidelineSummary {
  /** Drafts are listed only for people who can edit. */
  versions: GuidelineVersionSummary[];
}

export interface GuidelineVersionDetail extends GuidelineVersionSummary {
  rules: GuidelineRuleView[];
}

/** blocking: strict vs strict (publish refused). warning: a rule that will be ignored or is ambiguous. override: an allowed override of a preference. */
export interface ConflictItem {
  severity: 'blocking' | 'warning' | 'override';
  topic: string;
  rule: GuidelineRuleView;
  other: GuidelineRuleView & { guideline: string; scope: GuidelineScope; version: number | null };
  message: string;
}

export interface ConflictReport {
  blocking: number;
  items: ConflictItem[];
}

export interface GuidelineDiff {
  from: number;
  to: number;
  added: GuidelineRuleView[];
  removed: GuidelineRuleView[];
  changed: { before: GuidelineRuleView; after: GuidelineRuleView }[];
}

export interface ResolvedRule extends GuidelineRuleView {
  scope: GuidelineScope;
  guideline: string;
  /** Set when this rule replaced a preference from a stronger layer. */
  overrides: string | null;
}

export interface ResolvedContext {
  /** The exact versions used: what a conversation pins (Phase 5). */
  versions: { guidelineId: string; title: string; scope: GuidelineScope; version: number }[];
  rules: ResolvedRule[];
  dropped: { rule: GuidelineRuleView & { guideline: string }; reason: string }[];
  /** The block given to the model. */
  text: string;
}

// ---- Model registry (minimal in Phase 3, extended in Phase 5) ----

export const MODEL_CAPABILITIES = ['CHAT', 'TOOLS', 'VISION', 'IMAGE', 'EMBEDDING'] as const;
export type ModelCapability = (typeof MODEL_CAPABILITIES)[number];

const modelFields = {
  label: z.string().trim().min(1).max(80),
  capabilities: z.array(z.enum(MODEL_CAPABILITIES)).min(1).max(MODEL_CAPABILITIES.length),
};
/** Model providers the server can route to. Which ones work depends on server configuration (see ProviderStatus). */
/** Routing hint for chats where nobody picked a model: short questions use LIGHT models, long or heavy ones ADVANCED. */
export const MODEL_TIERS = ['LIGHT', 'STANDARD', 'ADVANCED'] as const;
export type ModelTier = (typeof MODEL_TIERS)[number];
export const TIER_LABEL: Record<ModelTier, string> = { LIGHT: 'Light (fast, cheap)', STANDARD: 'Standard', ADVANCED: 'Advanced (strongest)' };
/** Why a model answered. Codes, not text: the UI words them. */
export const ROUTE_REASONS = ['chosen', 'agent', 'short', 'long', 'default'] as const;
export type RouteReason = (typeof ROUTE_REASONS)[number];

export const MODEL_PROVIDERS = ['huggingface', 'openai', 'anthropic', 'gemini', 'bedrock', 'vertex', 'openai_compatible'] as const;
export type ModelProvider = (typeof MODEL_PROVIDERS)[number];
export const PROVIDER_LABEL: Record<ModelProvider, string> = {
  huggingface: 'Hugging Face',
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  gemini: 'Google Gemini',
  bedrock: 'Amazon Bedrock',
  vertex: 'Google Vertex AI',
  openai_compatible: 'OpenAI-compatible (LiteLLM, other gateways, local)',
};
/** Capabilities each provider adapter implements. A model can only claim what its provider supports. */
export const PROVIDER_CAPABILITIES: Record<ModelProvider, readonly ModelCapability[]> = {
  huggingface: ['CHAT', 'TOOLS', 'VISION', 'IMAGE', 'EMBEDDING'],
  openai: ['CHAT', 'TOOLS', 'VISION', 'IMAGE', 'EMBEDDING'],
  anthropic: ['CHAT', 'TOOLS', 'VISION'],
  gemini: ['CHAT', 'TOOLS', 'VISION', 'EMBEDDING'],
  bedrock: ['CHAT', 'TOOLS', 'VISION'],
  vertex: ['CHAT', 'TOOLS', 'VISION'],
  openai_compatible: ['CHAT', 'TOOLS', 'VISION', 'IMAGE', 'EMBEDDING'],
};

export interface ProviderStatus {
  id: ModelProvider;
  label: string;
  /** Credentials (or a base URL) are configured on the server. Says nothing about whether they are valid: use "Test" on a model. */
  configured: boolean;
  capabilities: readonly ModelCapability[];
}

export const createModelSchema = z
  .object({
    provider: z.enum(MODEL_PROVIDERS).default('huggingface'),
    modelId: z.string().trim().min(1).max(200),
    tier: z.enum(MODEL_TIERS).optional(), // new models start STANDARD
    ...modelFields,
  })
  .superRefine((v, ctx) => {
    const hf = v.provider === 'huggingface';
    if (!(hf ? /^[\w.-]+\/[\w.-]+(:[\w.-]+)?$/ : /^[\w.:/@-]+$/).test(v.modelId))
      ctx.addIssue({
        code: 'custom',
        path: ['modelId'],
        message: hf ? 'Use the Hugging Face id, e.g. org/model or org/model:provider' : 'Use the provider model id, e.g. gpt-4.1 or claude-opus-5-5',
      });
    const unsupported = v.capabilities.filter((c) => !PROVIDER_CAPABILITIES[v.provider].includes(c));
    if (unsupported.length) ctx.addIssue({ code: 'custom', path: ['capabilities'], message: `${PROVIDER_LABEL[v.provider]} does not support: ${unsupported.join(', ')}` });
  });
export type CreateModelInput = z.infer<typeof createModelSchema>;

export const updateModelSchema = z
  .object({ ...modelFields, enabled: z.boolean(), isAdminAi: z.boolean(), isChatDefault: z.boolean(), tier: z.enum(MODEL_TIERS), allowedRoles: z.array(z.enum(ROLE_KEYS)).max(ROLE_KEYS.length) })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export type UpdateModelInput = z.infer<typeof updateModelSchema>;

export interface AiModelView {
  id: string;
  provider: string;
  modelId: string;
  label: string;
  capabilities: ModelCapability[];
  enabled: boolean;
  isAdminAi: boolean;
  isChatDefault: boolean;
  /** Roles allowed to use the model; empty = everyone. */
  allowedRoles: RoleKey[];
  tier: ModelTier;
  createdAt: string;
}

// ---- Team chat (Phase 5) ----

export const createConversationSchema = z.object({
  projectId: z.uuid().nullable().default(null),
  agentId: z.uuid().nullable().default(null),
  modelId: z.uuid().nullable().default(null),
  instructions: optionalText(2000).default(null),
});
export type CreateConversationInput = z.infer<typeof createConversationSchema>;

export const updateConversationSchema = z
  .object({ title: z.string().trim().min(1).max(120), modelId: z.uuid().nullable(), instructions: optionalText(2000) })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export type UpdateConversationInput = z.infer<typeof updateConversationSchema>;

export const chatMessageSchema = z.object({ content: z.string().trim().min(1).max(8000) });

export type ChatMessageStatus = 'COMPLETE' | 'STREAMING' | 'FAILED' | 'STOPPED';

export interface ChatModelOption {
  id: string;
  label: string;
  isDefault: boolean;
}

export interface ChatMessageView {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  status: ChatMessageStatus;
  model: string | null;
  error: string | null;
  /** Documents the answer cites, numbered as in the answer text ([1], [2]…). */
  citations: Citation[];
  /** An action the agent proposed; it runs only after the user approves it. */
  proposal: ChatProposal | null;
  /** The owner's rating of an assistant answer. */
  feedback: 'up' | 'down' | null;
  /** Why this model answered (null for older messages). */
  routeReason: RouteReason | null;
  createdAt: string;
}

export const messageFeedbackSchema = z.object({ rating: z.enum(['up', 'down']).nullable() });
export const conversationSearchSchema = z.object({ q: z.string().trim().max(200).optional() });

export const proposalDecisionSchema = z.object({ decision: z.enum(['approve', 'reject']) });

export interface Citation {
  n: number;
  documentId: string;
  title: string;
  location: string | null;
}

export interface ConversationSummary {
  id: string;
  title: string;
  project: { id: string; name: string } | null;
  agent: { id: string; name: string } | null;
  updatedAt: string;
}

export interface PinnedGuideline {
  guidelineId: string;
  title: string;
  scope: GuidelineScope;
  version: number;
}

export interface ConversationDetail extends ConversationSummary {
  model: { id: string; label: string } | null;
  instructions: string | null;
  messages: ChatMessageView[];
  context: {
    pinned: PinnedGuideline[];
    /** What a refresh would pin now. */
    latest: PinnedGuideline[];
    stale: boolean;
    /** Why part of the context is missing (e.g. the agent's project is not accessible to you). */
    notes: string[];
  };
}

/** Server-Sent Events from POST /chat/conversations/:id/messages, one JSON object per `data:` line. */
export type ChatStreamEvent =
  | { type: 'start'; userMessage: ChatMessageView; assistantMessageId: string }
  | { type: 'delta'; text: string }
  | { type: 'done'; message: ChatMessageView }
  | { type: 'error'; message: string };

// ---- Super Admin AI ----

export const adminMessageSchema = z.object({ content: z.string().trim().min(1).max(4000) });

/** EXPIRED is computed (a PROPOSED action past its expiry); it is never stored. */
export type AdminActionStatus = 'PROPOSED' | 'EXECUTING' | 'EXECUTED' | 'FAILED' | 'REJECTED' | 'EXPIRED';

export interface AdminActionView {
  id: string;
  tool: string;
  preview: { title: string; lines: string[] };
  status: AdminActionStatus;
  error: string | null;
  createdAt: string;
  expiresAt: string;
}

export type AdminConversationItem =
  | { type: 'message'; id: string; role: 'user' | 'assistant'; content: string; createdAt: string }
  | { type: 'lookup'; id: string; tool: string; createdAt: string }
  | { type: 'action'; id: string; action: AdminActionView; createdAt: string };

export interface AdminConversationSummary {
  id: string;
  title: string;
  updatedAt: string;
}

export interface AdminConversationDetail extends AdminConversationSummary {
  items: AdminConversationItem[];
}

export interface AdminAiStatus {
  /** The server has a provider token. The token itself never leaves the server. */
  connected: boolean;
  model: { label: string; modelId: string } | null;
}

/** Confirming `create_user` returns the generated temporary password once, here only; it is never stored or sent to the model. */
export interface AdminActionResult {
  conversation: AdminConversationDetail;
  secret?: { label: string; value: string };
}

// ---- Response shapes ----

/** What the caller may do in a project. Computed by the API; the UI only uses it to hide controls. */
export interface ProjectAccess {
  role: ProjectRole | null; // null = Super Admin who is not a member
  canEdit: boolean;
  canManageMembers: boolean;
  canManageAdmins: boolean;
  canDelete: boolean;
}

export interface ProjectSummary {
  id: string;
  name: string;
  kind: ProjectKind;
  clientName: string | null;
  status: ProjectStatus;
  departments: { id: string; name: string }[];
  memberCount: number;
  myRole: ProjectRole | null;
  updatedAt: string;
}

/** OWNER > EDIT > USE. MODERATE = Super Admin seeing an agent that was not shared with them (view + delete). */
export type AgentAccessLevel = 'OWNER' | 'EDIT' | 'USE' | 'MODERATE';

export interface AgentAccess {
  level: AgentAccessLevel;
  canEdit: boolean;
  canShare: boolean;
  canDelete: boolean;
}

export interface AgentSummary {
  id: string;
  name: string;
  description: string | null;
  owner: { id: string; name: string };
  /** `name` is null when the viewer cannot access the linked project (its name is not revealed; its context will not load for them). */
  project: { id: string; name: string | null } | null;
  tools: AgentToolKey[];
  shareCount: number;
  access: AgentAccess;
  updatedAt: string;
}

export interface AgentShareView {
  id: string;
  targetType: AgentShareTarget;
  target: { id: string; name: string };
  permission: AgentSharePermission;
}

export interface AgentDetail extends AgentSummary {
  instructions: string;
  conversationStarters: string[];
  currentVersion: number;
  model: { id: string; label: string } | null;
  /** Only returned to the owner (who manages sharing) and moderators. */
  shares: AgentShareView[] | null;
}

export interface AgentVersionView {
  version: number;
  editedBy: string;
  createdAt: string;
  snapshot: { name: string; description: string | null; instructions: string; conversationStarters: string[]; projectId: string | null; tools: AgentToolKey[]; modelId?: string | null };
}

/** A model a project manager can approve for a project. */
export interface ProjectModelOption {
  id: string;
  label: string;
  provider: string;
  capabilities: ModelCapability[];
}

export interface ProjectDetail extends Omit<ProjectSummary, 'myRole' | 'memberCount'> {
  description: string | null;
  createdAt: string;
  members: { userId: string; name: string; email: string; role: ProjectRole; status: 'ACTIVE' | 'DISABLED' }[];
  access: ProjectAccess;
  /** Approved model ids; empty = no project restriction. */
  allowedModelIds: string[];
}

export interface Me {
  id: string;
  email: string;
  name: string;
  roles: RoleKey[];
  permissions: PermissionKey[];
  departments: { id: string; key: string; name: string }[];
}

export interface UserSummary {
  id: string;
  email: string;
  name: string;
  status: 'ACTIVE' | 'DISABLED';
  roles: RoleKey[];
  departments: { id: string; name: string }[];
  lastLoginAt: string | null;
  createdAt: string;
}

// ---- Project documents (Phase 6) ----

/** Accepted uploads: extension → MIME type stored and served. The API also checks the file's content. */
export const DOCUMENT_TYPES = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
} as const;
export type DocumentExtension = keyof typeof DOCUMENT_TYPES;
export const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024;

export type DocumentStatus = 'PROCESSING' | 'READY' | 'FAILED';

export interface DocumentView {
  id: string;
  title: string;
  mimeType: string;
  sizeBytes: number;
  status: DocumentStatus;
  error: string | null;
  chunkCount: number;
  /** Chunks with an embedding from the current embedding model (semantic search); the rest are keyword-only. */
  embeddedCount: number;
  uploadedBy: { id: string; name: string };
  createdAt: string;
  canDelete: boolean;
}

export const documentSearchSchema = z.object({ q: z.string().trim().min(2).max(200) });

export interface DocumentSearchHit {
  documentId: string;
  title: string;
  location: string | null;
  snippet: string;
  /** How it matched: keyword, semantic, or both. */
  match: 'keyword' | 'semantic' | 'both';
}

// ---- Usage, pricing, limits and analytics (Phase 8) ----

const money = z.coerce.number().min(0).max(1_000_000);
export const createPriceSchema = z.object({
  inputPerMillion: money.default(0),
  outputPerMillion: money.default(0),
  perImage: money.default(0),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, 'Use a 3-letter currency code').default('USD'),
  /** Defaults to now. A future date schedules a price change. */
  effectiveFrom: z.iso.datetime({ offset: true }).optional(),
});
export type CreatePriceInput = z.infer<typeof createPriceSchema>;

export interface ModelPriceView {
  id: string;
  inputPerMillion: string;
  outputPerMillion: string;
  perImage: string;
  currency: string;
  effectiveFrom: string;
  /** The price used for new calls right now. */
  active: boolean;
  createdAt: string;
}

export const LIMIT_SCOPES = ['ORGANIZATION', 'USER', 'DEPARTMENT', 'PROJECT'] as const;
export const LIMIT_METRICS = ['REQUESTS', 'TOKENS', 'IMAGES', 'COST'] as const;
export const LIMIT_PERIODS = ['DAY', 'MONTH'] as const;
export type LimitScope = (typeof LIMIT_SCOPES)[number];
export type LimitMetric = (typeof LIMIT_METRICS)[number];
export type LimitPeriod = (typeof LIMIT_PERIODS)[number];

export const createLimitSchema = z
  .object({
    scope: z.enum(LIMIT_SCOPES),
    /** User, department or project id. Leave empty for ORGANIZATION, or for the default limit of every user. */
    targetId: z.uuid().nullable().default(null),
    metric: z.enum(LIMIT_METRICS),
    period: z.enum(LIMIT_PERIODS),
    amount: z.coerce.number().positive().max(1e12),
  })
  .refine((v) => (v.scope === 'ORGANIZATION' ? v.targetId === null : v.scope === 'USER' || v.targetId !== null), {
    message: 'Pick a department or project; organization limits have no target',
    path: ['targetId'],
  });
export type CreateLimitInput = z.infer<typeof createLimitSchema>;

export interface UsageLimitView {
  id: string;
  scope: LimitScope;
  targetId: string | null;
  /** Name of the user, department or project; "Every user" for the default user limit. */
  targetLabel: string;
  metric: LimitMetric;
  period: LimitPeriod;
  amount: string;
  /** Usage so far in the current period (null for the per-user default: it differs per user). */
  used: string | null;
  resetsAt: string;
}

export const USAGE_GROUPS = ['day', 'week', 'month', 'user', 'department', 'project', 'agent', 'model', 'provider', 'kind'] as const;
export type UsageGroup = (typeof USAGE_GROUPS)[number];
const isoDate = z.iso.date();
export const usageQuerySchema = z
  .object({ from: isoDate, to: isoDate, groupBy: z.enum(USAGE_GROUPS).default('day') })
  .refine((v) => v.from <= v.to, { message: 'The start date must be on or before the end date', path: ['from'] })
  .refine((v) => (Date.parse(v.to) - Date.parse(v.from)) / 86_400_000 <= 366, { message: 'Pick at most one year', path: ['to'] });
export type UsageQuery = z.infer<typeof usageQuerySchema>;

export interface UsageRow {
  key: string;
  label: string;
  requests: number;
  failures: number;
  promptTokens: number;
  completionTokens: number;
  images: number;
  avgLatencyMs: number;
  /** Estimated from the admin's price list; null when no call in the group had a price. */
  estimatedCost: string | null;
  /** "MIXED" when the group spans several currencies. */
  currency: string | null;
}

export interface UsageReport {
  from: string;
  to: string;
  groupBy: UsageGroup;
  rows: UsageRow[];
  total: UsageRow;
}

export const auditQuerySchema = z.object({
  action: z.string().trim().max(80).optional(),
  actorId: z.uuid().optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  /** Id of the last row of the previous page. */
  cursor: z.uuid().optional(),
});
export type AuditQuery = z.infer<typeof auditQuerySchema>;

export interface AuditLogView {
  id: string;
  action: string;
  actor: { id: string; name: string; email: string } | null;
  targetType: string | null;
  targetId: string | null;
  detail: unknown;
  ip: string | null;
  createdAt: string;
}

export interface SystemHealth {
  database: { ok: boolean; latencyMs: number };
  providers: ProviderStatus[];
  storage: { ok: boolean; backend: 'local' | 's3' };
  last24h: { requests: number; failures: number; failureRate: number };
  documents: { processing: number; failed: number; chunksWithoutEmbedding: number };
}

// ---- Creative Studio (Phase 7) ----

/** Pixel sizes per aspect ratio (multiples of 64, ~1 megapixel). Providers with fixed sizes pick the closest shape. */
export const ASPECT_RATIOS = {
  '1:1': { width: 1024, height: 1024 },
  '16:9': { width: 1344, height: 768 },
  '9:16': { width: 768, height: 1344 },
  '4:3': { width: 1152, height: 896 },
  '3:4': { width: 896, height: 1152 },
  '3:2': { width: 1216, height: 832 },
  '2:3': { width: 832, height: 1216 },
} as const;
export type AspectRatio = keyof typeof ASPECT_RATIOS;
const aspectRatios = Object.keys(ASPECT_RATIOS) as [AspectRatio, ...AspectRatio[]];

export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

const brandSchema = z
  .object({
    /** Add the project's published brand and design guidelines to the prompt. */
    guidelines: z.boolean().default(true),
    /** Campaign or brief context, e.g. "Spring sale, audience: first-time buyers". */
    campaign: optionalText(500).default(null),
  })
  .default({ guidelines: true, campaign: null });

export const generateImageSchema = z.object({
  projectId: z.uuid(),
  /** Registry id of an image model; null = the first image model you may use. */
  modelId: z.uuid().nullable().default(null),
  prompt: z.string().trim().min(3).max(2000),
  negativePrompt: optionalText(500).default(null),
  aspectRatio: z.enum(aspectRatios).default('1:1'),
  seed: z.coerce.number().int().min(0).max(2 ** 31 - 1).optional(),
  brand: brandSchema,
  title: optionalText(120).default(null),
});
export type GenerateImageInput = z.infer<typeof generateImageSchema>;

export const editImageSchema = z.object({
  modelId: z.uuid().nullable().default(null),
  /** EDIT changes the image as the prompt says; VARIATION keeps the subject and explores alternatives. */
  kind: z.enum(['EDIT', 'VARIATION']).default('EDIT'),
  /** Required for edits; variations reuse the source prompt when empty. */
  prompt: optionalText(2000).default(null),
  /** How far the result may move from the source, 0.1 (subtle) to 1 (free). */
  strength: z.coerce.number().min(0.1).max(1).default(0.6),
  brand: brandSchema,
});
export type EditImageInput = z.infer<typeof editImageSchema>;

export const updateAssetSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    tags: z.array(z.string().trim().toLowerCase().min(1).max(40)).max(20),
    archived: z.boolean(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export type UpdateAssetInput = z.infer<typeof updateAssetSchema>;

export const assetQuerySchema = z.object({
  projectId: z.uuid().optional(),
  q: z.string().trim().max(200).optional(),
  kind: z.enum(['GENERATED', 'EDITED', 'VARIATION', 'UPLOAD']).optional(),
  tag: z.string().trim().toLowerCase().max(40).optional(),
  archived: z.enum(['true', 'false']).default('false'),
  cursor: z.uuid().optional(),
});
export type AssetQuery = z.infer<typeof assetQuerySchema>;

export const reviewAssetSchema = z.object({ modelId: z.uuid().nullable().default(null) });

export type AssetKind = 'GENERATED' | 'EDITED' | 'VARIATION' | 'UPLOAD';
export type CreativeJobStatus = 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED';

export interface CreativeReview {
  summary: string;
  /** 1 (poor) to 5 (excellent). */
  scores: { brandAlignment: number; clarity: number; composition: number; textLegibility: number };
  strengths: string[];
  issues: { severity: 'low' | 'medium' | 'high'; note: string }[];
  suggestions: string[];
  /** Always shown: AI feedback is not a legal, accessibility or compliance review. */
  disclaimer: string;
  model: string;
}

export interface AssetView {
  id: string;
  projectId: string;
  projectName: string;
  title: string;
  kind: AssetKind;
  mimeType: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  prompt: string | null;
  negativePrompt: string | null;
  params: Record<string, unknown>;
  /** Attribution: model label and provider id, or null for uploads. */
  model: { label: string | null; provider: string; modelId: string } | null;
  createdBy: { id: string; name: string };
  parentId: string | null;
  rootId: string | null;
  version: number;
  tags: string[];
  review: CreativeReview | null;
  archived: boolean;
  createdAt: string;
  /** The caller may archive, retag or delete it (creator, project admin or project manager). */
  canManage: boolean;
}

export interface AssetDetail extends AssetView {
  /** Every version in the family, oldest first. */
  versions: Pick<AssetView, 'id' | 'kind' | 'version' | 'title' | 'createdAt'>[];
}

export interface CreativeJobView {
  id: string;
  projectId: string;
  kind: 'GENERATE' | 'EDIT' | 'VARIATION';
  status: CreativeJobStatus;
  prompt: string;
  params: Record<string, unknown>;
  model: { label: string; modelId: string } | null;
  sourceAssetId: string | null;
  resultAssetId: string | null;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface CreativeModelOption {
  id: string;
  label: string;
  provider: string;
  capabilities: ModelCapability[];
}

/** An action an agent proposed in chat. Nothing runs until the user approves it. */
export interface ChatProposal {
  tool: 'generate_image';
  prompt: string;
  aspectRatio: AspectRatio;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  jobId: string | null;
}
