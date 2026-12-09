# API Reference

Every response carries `X-Request-Id` (the web proxy's id when it sent a valid one); API logs use the same id.

Base URL from the browser: `/api` (proxied by Next.js). Directly: `http://127.0.0.1:3001`. JSON only; bodies up to 100 KB.

Common rules:

- Every route needs a valid `sid` session cookie unless marked **public**. Missing/expired → `401`.
- Every non-GET request must carry `Origin: <APP_BASE_URL>` (browsers do this). Otherwise `403 Cross-origin request rejected`.
- Validation errors → `400 { message: "Invalid request", errors: [{ path, message }] }`.
- Records outside the caller's organization behave as missing (`404`).

## Auth

| Method | Path | Access | Body | Result |
|---|---|---|---|---|
| POST | `/auth/login` | public; 20/min per IP and per email (`LOGIN_RATE_LIMIT_PER_MINUTE`) | `{ email, password }` | `204` + `Set-Cookie: sid` (HttpOnly, SameSite=Lax, Secure in production). `401 Invalid email or password` for any failure; `429` when limited |
| POST | `/auth/logout` | public (clears even an expired cookie) | — | `204` |
| GET | `/auth/me` | signed in | — | `Me`: `{ id, email, name, roles[], permissions[], departments[] }` |
| POST | `/auth/password` | signed in | `{ currentPassword, newPassword (12–256) }` | `204`; other sessions of the user are signed out. `401` if current password wrong |

## Users and departments

| Method | Path | Permission | Body | Result |
|---|---|---|---|---|
| GET | `/users` | `users.read` | — | `UserSummary[]` of the caller's organization (no deleted users) |
| POST | `/users` | `users.manage` | `{ email, name, password, roles[1..3], departmentIds[] }` | `201 UserSummary`; `409` duplicate email; `400` unknown role/department |
| PATCH | `/users/:id` | `users.manage` | any of `{ name, status: ACTIVE\|DISABLED, roles[], departmentIds[] }` | `200 UserSummary`. Role/status change signs the user out everywhere. `400` if you would demote/disable yourself or remove the last active Super Admin |
| GET | `/users/directory` | `agents.create` | — | Active users of the caller's organization, `[{ id, name, email }]` only (share picker) |
| GET | `/departments` | signed in | — | `[{ id, key, name }]` |

`UserSummary`: `{ id, email, name, status, roles[], departments[{ id, name }], lastLoginAt, createdAt }`. Password hashes are never returned.

## Projects

Visibility: Super Admins (`projects.manage`) see every project of their organization; everyone else sees only projects they are a member of. Any other project, including deleted ones and other organizations' projects, is `404`. Visible but not permitted is `403`.

| Method | Path | Who | Body | Result |
|---|---|---|---|---|
| GET | `/projects` | signed in | — | `ProjectSummary[]` visible to the caller, most recently updated first |
| POST | `/projects` | `projects.manage` | `{ name (2–120), kind: CLIENT\|INTERNAL, clientName (required for CLIENT), description?, departmentIds[] }` | `201 ProjectDetail`; `409` name taken (case-insensitive, per organization) |
| GET | `/projects/model-registry` | `projects.manage` | — | `ProjectModelOption[]`: enabled chat/image/vision models a project manager may approve |
| GET | `/projects/:id` | member or `projects.manage` | — | `ProjectDetail` incl. `members[]` and `access` |
| PATCH | `/projects/:id` | project ADMIN or `projects.manage` | any of `{ name, kind, clientName, description, status, departmentIds, allowedModelIds }`. `allowedModelIds` (approved models; empty = no restriction) needs `projects.manage`, else 403; ids must be registered models of the organization, else 400 | `200 ProjectDetail` (incl. `allowedModelIds`) |
| DELETE | `/projects/:id` | `projects.manage` | — | `204` (soft delete; name becomes free) |
| PUT | `/projects/:id/members/:userId` | MEMBER role: project ADMIN or `projects.manage`. ADMIN role (or changing an admin): `projects.manage` | `{ role: ADMIN\|MEMBER }` | `200 ProjectDetail`. `400` if the user is disabled, or is made ADMIN without a global Project Admin/Super Admin role. `404` for users of another organization |
| DELETE | `/projects/:id/members/:userId` | same rule as PUT, based on the member's current role | — | `204`; access ends immediately |

`ProjectSummary`: `{ id, name, kind, clientName, status, departments[], memberCount, myRole, updatedAt }`.
`ProjectDetail`: `{ id, name, kind, clientName, description, status, departments[], members[{ userId, name, email, role, status }], createdAt, updatedAt, access: { role, canEdit, canManageMembers, canManageAdmins, canDelete } }`.

## Agents

Visibility: the owner; people the agent is shared with directly; everyone who can access a shared project (as `ProjectAccessService` decides); members of a shared department; and moderators (`agents.manage`). Project and department shares are evaluated live: leaving the project or department removes access. Anyone else gets `404`. Visible but not permitted is `403`.

| Method | Path | Who | Body | Result |
|---|---|---|---|---|
| GET | `/agents` | signed in | — | `AgentSummary[]` the caller can see, most recently updated first |
| POST | `/agents` | `agents.create` | `{ name (2–80), description?, instructions (10–8000), conversationStarters[≤4], projectId?, tools[] }` | `201 AgentDetail` (version 1). `400` project tools without a project; `404` project you cannot access |
| GET | `/agents/:id` | any access | — | `AgentDetail` |
| PATCH | `/agents/:id` | owner or EDIT | any agent field | `200 AgentDetail`; saves a new version. `409` concurrent edit |
| DELETE | `/agents/:id` | owner or `agents.manage` | — | `204` (soft delete) |
| GET | `/agents/:id/versions` | owner or EDIT | — | `AgentVersionView[]`, newest first |
| POST | `/agents/:id/versions/:version/restore` | owner or EDIT | — | `201 AgentDetail`; the old snapshot is saved as a new version |
| POST | `/agents/:id/shares` | owner | `{ targetType: USER\|PROJECT\|DEPARTMENT, targetId, permission: USE\|EDIT (EDIT only for USER) }` | `201 AgentDetail`; upsert (changes the permission if already shared). `404` user of another organization, or a project you cannot access |
| DELETE | `/agents/:id/shares/:shareId` | owner | — | `200 AgentDetail` |

`AgentSummary`: `{ id, name, description, owner{ id, name }, project{ id, name\|null }\|null, tools[], shareCount, access{ level: OWNER\|EDIT\|USE\|MODERATE, canEdit, canShare, canDelete }, updatedAt }`. `project.name` is `null` when the caller cannot access that project.
`AgentDetail` adds `{ instructions, conversationStarters, currentVersion, shares[{ id, targetType, target{ id, name }, permission }]\|null }`; `shares` is returned only to the owner and moderators.

## Guidelines

Read: company and department guidelines by everyone in the organization; project guidelines by whoever can access the project (others get `404`). Edit a draft: `guidelines.publish` everywhere, or project ADMINs with `guidelines.propose` for their projects. Publish: `guidelines.publish` only. Drafts are visible only to editors.

| Method | Path | Who | Body | Result |
|---|---|---|---|---|
| GET | `/guidelines` | signed in | — | `GuidelineSummary[]` visible to the caller |
| POST | `/guidelines` | see above | `{ scope, projectId?, departmentId?, title }` | `201 GuidelineDetail` (no versions yet). `409` scope already has guidelines; `400` department not assigned to the project |
| GET | `/guidelines/:id` | reader | — | `GuidelineDetail` incl. `versions[]` and `access{ canEdit, canPublish }` |
| GET | `/guidelines/:id/versions/:version` | reader (drafts: editor) | — | `GuidelineVersionDetail` with `rules[]` |
| GET | `/guidelines/:id/diff?from=&to=` | reader | — | `{ from, to, added[], removed[], changed[{ before, after }] }` |
| PUT | `/guidelines/:id/draft` | editor | `{ note?, rules[≤200]{ section, topic?, value?, strength, statement } }` | `200 GuidelineDetail`; creates the next version as DRAFT or replaces the draft's rules |
| DELETE | `/guidelines/:id/draft` | editor | — | `204` |
| GET | `/guidelines/:id/draft/check` | editor | — | `ConflictReport { blocking, items[{ severity: blocking\|warning\|override, topic, rule, other, message }] }` |
| POST | `/guidelines/:id/draft/publish` | `guidelines.publish` | — | `200 GuidelineDetail`; `409 { message, report }` when a MUST rule contradicts another MUST rule |
| GET | `/guidelines/resolve?projectId=&departmentIds=a,b` | signed in (+ project access) | — | `ResolvedContext { versions[], rules[], dropped[], text }`: what the AI receives |

Precedence (strongest first): platform rules (code) > company > project > department > project department > agent instructions > task instructions (chat). A topic rule (`topic` + `value`) conflicts with another when the values differ: MUST vs MUST blocks publishing; a weaker SHOULD under a MUST is dropped (warning); a weaker layer may override a stronger SHOULD (shown as an override).

## Models (`models.manage`)

| Method | Path | Body | Result |
|---|---|---|---|
| GET | `/models` | — | `AiModelView[]` of the caller's organization |
| GET | `/models/providers` | — | `ProviderStatus[]`: `{ id, label, configured, capabilities[] }` per provider (huggingface, openai, anthropic, gemini, bedrock, vertex, openai_compatible). `configured` means credentials are set, not that they work |
| POST | `/models` | `{ provider (default huggingface), modelId, label, capabilities[] }` | `201 AiModelView`; `409` already registered; `400` a capability the provider does not support |
| PATCH | `/models/:id` | any of `{ label, capabilities, enabled, isAdminAi, isChatDefault, allowedRoles[] }` (empty `allowedRoles` = every role) | `200`; setting `isAdminAi` / `isChatDefault` clears it on the previous model. `400` if the Admin AI model would be disabled or lack TOOLS, or the chat default would be disabled or lack CHAT |
| DELETE | `/models/:id` | — | `204` |
| POST | `/models/:id/test` | — | `200 { ok, reply }` after one tiny request through the gateway (embedding-only models reply "embedding with N dimensions"); `503` no token, `502` provider error |

## Admin AI (`admin_ai.use`)

Conversations and actions belong to the Super Admin who created them; anyone else gets `404`.

| Method | Path | Body | Result |
|---|---|---|---|
| GET | `/admin-ai/status` | — | `{ connected, model: { label, modelId } \| null }` (never the token) |
| GET | `/admin-ai/conversations` | — | `[{ id, title, updatedAt }]`, newest first (50) |
| POST | `/admin-ai/conversations` | `{ content (1–4000) }` | `201 AdminConversationDetail` after the model has answered. `409` no Admin AI model, `503` not connected, `502` provider error |
| GET | `/admin-ai/conversations/:id` | — | `AdminConversationDetail` |
| POST | `/admin-ai/conversations/:id/messages` | `{ content }` | `201 AdminConversationDetail` |
| POST | `/admin-ai/actions/:id/confirm` | — | `200 { conversation, secret? }`: executes the proposal once. `409` expired or already handled. A failure is recorded as `FAILED` with its reason (still `200`) |
| POST | `/admin-ai/actions/:id/reject` | — | `200 { conversation }` |

`AdminConversationDetail`: `{ id, title, updatedAt, items[] }`; an item is a `message` (user/assistant), a `lookup` (a read tool the model used) or an `action` (`{ id, tool, preview{ title, lines[] }, status: PROPOSED|EXECUTING|EXECUTED|FAILED|REJECTED|EXPIRED, error }`). `secret` (`create_user` only) is the generated temporary password, returned once and never stored.

Tools: lookups `find_users`, `list_departments`, `list_projects`, `get_project`, `user_access`, `search_audit`; changes `create_user`, `update_user`, `create_project`, `update_project`, `set_project_member`, `remove_project_member` (defined in `apps/api/src/ai/admin-tools.ts`).

## Chat (`chat.use`)

A conversation belongs to the user who created it; anyone else gets `404`. A project chat also needs live access to the project (`404` once it is lost). A chat with an agent needs the agent to still be usable by the caller (`403` on send once it is not).

| Method | Path | Body | Result |
|---|---|---|---|
| GET | `/chat/models?projectId=` | — | `[{ id, label, isDefault }]`: enabled CHAT models the role may use, default first. With `projectId`: only that project's approved models (404 if no access) |
| GET | `/chat/conversations` | — | `ConversationSummary[]` (own, not deleted, project still accessible), newest first (100) |
| POST | `/chat/conversations` | `{ projectId?, agentId?, modelId?, instructions? (≤2000) }` | `201 ConversationDetail`; pins the latest published guidelines (company + the user's departments + project). With an agent: its model, and its project if it has the project-guidelines tool **and** the caller can access that project. `409` no chat model, `400` model not usable, `404` project/agent not accessible |
| GET | `/chat/conversations/:id` | — | `ConversationDetail { …summary, model, instructions, messages[], context{ pinned[], latest[], stale, notes[] } }` |
| PATCH | `/chat/conversations/:id` | any of `{ title, modelId, instructions }` | `200 ConversationDetail` |
| DELETE | `/chat/conversations/:id` | — | `204` (soft delete) |
| POST | `/chat/conversations/:id/context/refresh` | — | `200 ConversationDetail`, pinned to the latest published versions |
| POST | `/chat/conversations/:id/messages` | `{ content (1–8000) }` | **`text/event-stream`**: `data: {"type":"start",userMessage,assistantMessageId}`, `{"type":"delta",text}`…, optional `{"type":"error",message}`, then `{"type":"done",message}`. Errors before streaming are JSON: `403` agent no longer shared, `409` no model / an answer is still being written, `429` over 30 messages a minute, `503` not connected |
| GET | `/chat/conversations?q=` | — | Search (≤200 characters): own conversations whose title or any message contains `q` (case-insensitive; `%` and `_` are literal) |
| PUT | `/chat/conversations/:id/messages/:messageId/feedback` | `{ rating: up|down|null }` | `200 ChatMessageView`. Own conversation, assistant answers only; others `404` |
| POST | `/chat/conversations/:id/messages/:messageId/proposal` | `{ decision: approve|reject }` | `200 ChatMessageView`. Approving an agent's image proposal needs `creative.use` and a project chat, and starts a Creative Studio job with the **user's** permissions. `409` already decided |
| POST | `/chat/conversations/:id/stop` | — | `200 ConversationDetail` once the answer in progress is stopped and saved (status `STOPPED`). Closing the stream connection also stops it |

## Documents (project access)

Every route returns `404` unless the caller can access the document's project.

| Method | Path | Who | Body | Result |
|---|---|---|---|---|
| GET | `/projects/:projectId/documents` | project access | — | `DocumentView[]` (newest first): status, chunk count, chunks with embeddings, `canDelete` |
| POST | `/projects/:projectId/documents` | `documents.upload` + project access | multipart `file` (one) | `201 DocumentView` (READY, or FAILED with `error` when the file cannot be read). `400` wrong or mismatching type, empty; `413` over 20 MB; `429` over 20 uploads a minute |
| GET | `/projects/:projectId/documents/search?q=` | project access | — | `DocumentSearchHit[]` (up to 10): `{ documentId, title, location, snippet, match: keyword / semantic / both }` |
| GET | `/documents/:id/file` | project access | — | The file, as an attachment |
| DELETE | `/documents/:id` | uploader or project admin | — | `204`; `403` for other members |

Search: PostgreSQL full-text search (any query word, ranked) merged with vector similarity by reciprocal rank fusion when the organization has an enabled model with the `EMBEDDING` capability (the oldest one is used). Chunks are embedded in the background after uploads and searches. Project chats (and agents with the project document search tool) send the top 5 excerpts with each message; `ChatMessageView.citations` lists the ones the answer cites as `[n]`.

## Creative Studio (`creative.use`)

Everything is project-scoped: a project the caller cannot access is `404`. Jobs run in the API process with a durable row each; a restart marks unfinished jobs FAILED. At most 2 active jobs per user; a job times out after 240 s.

| Method | Path | Body | Result |
|---|---|---|---|
| GET | `/creative/models?projectId=` | — | `CreativeModelOption[]`: enabled IMAGE and VISION models the caller's role may use (with `projectId`: only the project's approved ones) |
| POST | `/creative/jobs` | `{ projectId, prompt (3–2000), negativePrompt?, aspectRatio, modelId?, seed?, title?, brand: { guidelines, campaign? } }` | `202 CreativeJobView`. `429` over a limit or 2 active jobs; `409` no image model |
| GET | `/creative/jobs` / `/creative/jobs/:id` | — | Own jobs, newest first / one job |
| POST | `/creative/jobs/:id/cancel` | — | `200 CreativeJobView` (CANCELLED) |
| GET | `/creative/assets?projectId=&kind=&tag=&q=&archived=&cursor=` | — | `{ items: AssetView[], nextCursor }`; `q` is full-text over title and prompt |
| GET | `/creative/assets/:id` | — | `AssetDetail` with attribution (model, prompt, brand context, creator), versions and the latest review |
| POST | `/projects/:projectId/creative/assets` | multipart `file` (PNG, JPEG or WebP by content, ≤15 MB) | `201 AssetDetail` |
| GET | `/creative/assets/:id/file[?download=1]` | — | The image (`nosniff`, private cache) |
| POST | `/creative/assets/:id/edits` | `{ kind: EDIT|VARIATION, prompt?, strength 0.1–1, modelId?, brand }` | `202 CreativeJobView`; the result is a new version, the original never changes |
| POST | `/creative/assets/:id/review` | `{ modelId? }` | `200 AssetDetail` with `review` (scores 1–5, strengths, issues, suggestions, disclaimer). Needs a VISION model |
| PATCH | `/creative/assets/:id` | any of `{ title, tags[], archived }` | Creator, project admin or `projects.manage` |
| DELETE | `/creative/assets/:id` | — | `204`; soft-deletes the row and removes the file; other versions stay |

## Usage, limits, analytics and audit

All figures are scoped to the caller's organization. Costs are **estimated** from the model price list at the time of each call.

| Method | Path | Permission | Body | Result |
|---|---|---|---|---|
| GET | `/models/:id/prices` | `models.manage` | — | `ModelPriceView[]`, newest first, `active` marks the current one |
| POST | `/models/:id/prices` | `models.manage` | `{ inputPerMillion, outputPerMillion, perImage, currency, effectiveFrom? }` | `201 ModelPriceView[]`. Prices are never edited: a change is a new row |
| GET | `/admin/limits` | `models.manage` | — | `UsageLimitView[]` with usage so far and reset time |
| POST | `/admin/limits` | `models.manage` | `{ scope: ORGANIZATION|USER|DEPARTMENT|PROJECT, targetId? (null USER = default per person), metric: REQUESTS|TOKENS|IMAGES|COST, period: DAY|MONTH, amount }` | `201 UsageLimitView[]`; `409` one limit per target, metric and period |
| DELETE | `/admin/limits/:id` | `models.manage` | — | `204` |
| GET | `/analytics/usage?from=&to=&groupBy=` | `analytics.read` | — | `UsageReport` grouped by day, week, month, user, department, project, agent, model, provider or kind (≤366 days, UTC) |
| GET | `/admin/system` | `analytics.read` | — | `SystemHealth`: database latency, storage (`ok` and `backend`: local or s3), provider credentials present, last-24h failure rate, document backlog |
| GET | `/admin/audit?action=&actorId=&from=&to=&cursor=` | `audit.read` | — | `{ items: AuditLogView[], nextCursor }`, 50 per page, newest first; `action` matches a prefix |

Limits are checked before every AI call (chat, Admin AI, image jobs, reviews, model tests). Over a limit the API answers `429` with which limit, the usage and when it resets.

## Health (public)

| GET | `/health/live` | `{ status: "ok" }` |
|---|---|---|
| GET | `/health/ready` | `200 { status, database: "up" }` or `503` |
