# Progress

Last updated: 2026-12-09. Branch `feat/phases-7-9` (not pushed). Baseline audit: [audit-2026-12-09](audit-2026-12-09.md); decisions: [ARCHITECTURE_DECISIONS](../architecture/ARCHITECTURE_DECISIONS.md).

## Completed

**Phase 0 — Environment inspection** ([audit](../architecture/environment-audit.md), [design + ERD + plan](../architecture/system-design.md), [decisions](../architecture/decisions.md))

**Phase 1 — Foundation**

- Installed (approved): PostgreSQL 17.12 service, VS 2022 Build Tools (MSVC + SDK), pgvector 0.8.7 (installed, blocked by Smart App Control).
- pnpm monorepo: `apps/api`, `apps/web`, `packages/shared`, `packages/database`.
- Database: app role + dev/test databases (`scripts/db-setup.ps1`), Prisma migration `init` (identity, roles, permissions, departments, sessions, audit), email CHECK, append-only audit trigger, idempotent seed.
- Auth: Argon2id login, server-side sessions, Origin-based CSRF defence, per-IP and per-email rate limits, logout, change password.
- Users and roles: permission-based guard, user list/create/update (roles, status, departments), lockout protection, session revocation on role/status change, audit trail.
- Web: sign-in, app shell with permission-aware navigation for the five experiences, user management, settings (password), light/dark mode, responsive sidebar.

**Phase 2 — Project management**

- Migration `projects`: `projects`, `project_members` (ADMIN/MEMBER), `project_departments`; composite FKs keep everything inside one organization; case-insensitive unique active project names.
- `ProjectAccessService`: single gate for project visibility (404 for non-members, other organizations, deleted projects) and `allowedProjectIds()` for later retrieval filters. Policy in the unit-tested `accessFor()`.
- API: list, create (Super Admin), view, edit (project admin), soft delete (Super Admin), add/change/remove members with role rules. All changes audited.
- Web: projects grid, create form, project workspace (overview, departments, members, edit, delete with confirmation) with labelled placeholders for guidelines (Phase 4), chat (Phase 5) and documents (Phase 6).
- Fixes: the dev API restarted whenever the web dev server wrote its log (`node --watch-path` on Windows), which broke sign-in through the proxy: now `node --watch`. E2E uses its own Next build folder so it can run while `pnpm dev` is open.

**Phase 2b — Agent builder** (added on request; agents become runnable in Phase 5)

- Migration `agents`: `agents`, insert-only `agent_versions`, `agent_shares` with CHECKs (exactly one target; EDIT only for people). Permissions `agents.create` (all roles) and `agents.manage` (Super Admin moderation).
- Build an agent: instructions, up to 4 conversation starters, optional project, tools (project guidelines → Phase 4, project document search → Phase 6, image generation → Phase 7). The model is chosen once the Phase 5 model registry exists.
- Share with people (can use / can edit), a whole project or a department; project and department access follows live membership. Only the owner shares; owner and moderators delete. Every save is a version; any version can be restored as a new one.
- Rule: a shared agent always runs with the runner's permissions.
- API `/agents` (+ `/users/directory` for the share picker); web `/agents` (My agents / Shared with me), builder, read-only view for users, sharing and history panels.

**Phase 3 — Super Admin AI** (built and tested against a scripted model; live once `HF_TOKEN` is set)

- Migration `admin_ai`: model registry `ai_models` (brought forward from Phase 5; one Admin AI model per organization), `admin_conversations`, `admin_messages`, `admin_actions` (status flow enforced by a trigger).
- `ModelGateway` adapter → Hugging Face router (OpenAI-compatible, plain `fetch`, 90 s timeout); token server-side only.
- 12 typed tools: 6 lookups (users, departments, projects, project detail, a user's access, audit search) and 6 changes (create/update user, create/update project, add/change/remove project member).
- Propose → preview → confirm → execute → audit; reject; 15-minute expiry; only the proposing admin can confirm; `create_user` shows a one-time temporary password that is never stored or sent to the model.
- Web: Admin AI (conversation list, thread, lookup markers, action cards with Confirm/Reject, readiness banners) and Models (add, test, enable/disable, choose the Admin AI model).

**Phase 4 — Guideline engine**

- Migration `guidelines`: one guideline per scope (company, department, project, project department), insert-only versions (DRAFT → PUBLISHED → SUPERSEDED, enforced by triggers), rules with section, optional topic + value, MUST/SHOULD and text.
- Engine (`guideline-engine.ts`, unit-tested): conflict classification, conflict check against every guideline that can apply together, precedence resolver with platform rules on top, version diff.
- API: create, drafts (save / discard), conflict check, publish (blocked by MUST-vs-MUST conflicts, one transaction with an advisory lock), version view, diff, context resolve.
- Web: Guidelines list and create form, guideline page (published rules, draft editor with reorder, conflict report, publish, history with compare), project page panel with the project's guidelines and an "AI context" preview.
- Not in this phase: optional AI review of semantic conflicts (needs a live model), conversation pinning and task-level rules (with chat, Phase 5).

**Phase 5 — Team chat**

- Migration `chat`: `conversations`, `chat_messages` (status, model used, token usage), `conversation_guidelines` (pinned versions), `ai_models.is_chat_default` (one per organization), `agents.model_id`.
- Gateway streaming (`ModelGateway.stream`, OpenAI-compatible SSE with usage, 3-minute timeout, abort).
- API `/chat/*`: chat models, conversations (private to their owner, project access re-checked), send with Server-Sent Events, Stop (explicit endpoint and connection close), context refresh, rename/model switch, delete. 30 messages a minute per user, one answer at a time per conversation.
- Context: platform rules + company + the user's departments + the chat's project, pinned when the chat starts; a banner offers "Use latest" when newer versions are published. Agent instructions and optional task instructions sit below the guidelines.
- Agents are runnable: model per agent, runner's permissions (the agent's project is used only if the runner can access it), a revoked share stops the chat.
- Web: Chat page (conversation list, new chat with project / model / task instructions, streaming with Stop, guideline banner), "Chat with this agent", "Start project chat", agent model picker, "Default for chat" on Models.
- Not in this phase: Markdown rendering (answers are plain text), conversation search, per-role model access (Phase 8), optional AI review of guideline conflicts, document search and image tools (Phases 6–7).

**Phase 6 — Project documents and retrieval**

- Migration `documents`: `documents`, `document_chunks` (full-text GIN index, `real[]` embeddings per D10), `chat_messages.citations`, model capability `EMBEDDING`.
- Upload with type allowlist and content check, 20 MB limit, zip-bomb guard, PDF parsing in a worker thread; extraction (PDF per page, Word, Excel per sheet, text/Markdown/CSV) and chunking with locations; storage by UUID; download as attachment; delete (uploader or project admin).
- Search: full-text (works now) plus vector similarity merged by rank fusion once an embedding model exists; background embedding backfill; falls back to keyword-only.
- Chat: project chats and agents with the document search tool get the top 5 excerpts as fenced, untrusted data; answers record the sources they cite; the UI lists them with download links.
- Web: Documents panel on the project page (upload, status, search, download, delete), sources under chat answers, "Embeddings" capability on Models.
- Cross-project leakage suite (`test/documents.int-spec.ts`): other members, projects and organizations, lost membership, shared agents, deleted documents, vectors.
- Not in this phase: OCR for scanned PDFs, document versions, company/department libraries, pgvector + HNSW (server, Phase 9), live check of the HF embedding route.

**Provider abstraction (2026-12-09)**

- `ModelGateway` routes per model to adapters: Hugging Face router, OpenAI, Anthropic (official SDK), Gemini (OpenAI-compatible endpoint) and any OpenAI-compatible server (local or self-hosted). Keys per provider in `.env`; the Models page shows which providers have credentials.
- Timeouts, retries with backoff (network errors, 408/425/429/5xx, `Retry-After` honoured, capped), and one error vocabulary (bad key → 503, rate limit → 429, unknown model → 502, timeout → 504). No silent fallback to another model.
- Images as chat input (vision), embeddings, text-to-image and image-to-image where the provider supports them. Capabilities a provider lacks are refused when a model is registered.
- Amazon Bedrock (Converse API) and Google Vertex AI adapters: see `docs/deployment/cloud-model-providers.md`. Tested against local fake servers (real AWS SDK requests, bearer and SigV4 auth); **not yet run against real Bedrock or Vertex** (no credentials).
- Not done: live calls to any provider (no credentials); Bedrock/Vertex embeddings and images.

**Model routing and approved models (2026-12-09)**

- Per-project approved models (chat, image, review), enforced in the API; only `projects.manage` changes it. Rule-based routing by model tier (light / standard / advanced) when nobody picked a model, with the reason recorded and shown. Details: `docs/operations/model-routing.md`.
- App renamed to **Markivis AI** (visible name only; the internal package scope `@companyai/*` and the repo folder are unchanged).
- The approved list also governs embeddings: per-project embedding model, no embedding at all for a project that approves none (keyword search only).
- Not done: a router *model*, prompt redaction, per-department default models.

**Phase 8 — Usage, pricing, limits, analytics**

- Every AI call (chat, Admin AI, embeddings, images, reviews, model tests) records a `usage_events` row: who, project, agent, model, provider, tokens, images, latency, outcome, estimated cost. Append-only.
- Price list per model with effective dates (immutable rows); costs labelled "estimated" everywhere.
- Limits per organization, person (default and per person), department and project; requests, tokens, images or estimated cost; per day or month (UTC). Checked in the API before each call; 429 with a clear message.
- Per-model role access (`allowedRoles`).
- Web: **Usage** (stat tiles, per-day chart with table view, breakdown by person, department, project, agent, model, provider or kind, system health), **Limits**, **Audit log** viewer, pricing and role access on **Models**.

**Phase 7 — Creative Studio**

- Generate, edit and make variations of images in a project; aspect ratios; brand guidelines (visual rules) and campaign brief added to the prompt and recorded with the image; jobs with status, cancel, 2 active per user, 240 s timeout, restart-safe.
- Versioned library per project (originals never change): search, tags, archive, upload, download, delete; attribution (model, prompt, brand context, creator).
- AI creative review with a vision model: scores, strengths, issues, suggestions, with a disclaimer.
- Agents with the image tool propose images in chat; nothing runs until the user approves, and then it runs with the user's permissions and limits.

**Phase 9 — Production readiness (partial)**

- Structured JSON logs with request ids, no content, and secret redaction as a safety net.
- Backup (`scripts\backup.ps1`) and verified restore (`scripts\restore.ps1 -Verify`), tested on the dev database.
- Security review of the new code with fixes: [security-review-2026-12-09](../security/security-review-2026-12-09.md).
- AWS deployment design, operations runbook, testing guide: [aws.md](../deployment/aws.md), [runbook.md](../operations/runbook.md), [testing.md](../testing/testing.md).
- File storage backends: `STORAGE_BACKEND=local|s3` (S3 or any S3-compatible server such as LocalStack or MinIO), one-time `pnpm --filter @companyai/api storage:copy`, tested through the whole API against a fake S3 server. Not tested against real AWS S3 or LocalStack (no account, no Docker on this machine).
- Not done: Dockerfiles and container build (Docker is excluded on this machine), pgvector search path (blocked here), any AWS provisioning.

**Product improvements**

- Chat: Markdown answers rendered safely (code blocks with copy, tables, lists), copy answer, good/bad rating, "Ask again", conversation search over titles and message text.
- Retrieval: the prompt separates document facts (cited as [n]) from general knowledge; invented source numbers are never turned into citations (tested).
- Fixed: `%` and `_` in search boxes matched everything (Prisma passes LIKE wildcards); now escaped in chat search, audit filter and Admin AI user lookup.

**Tests (all passing, 2026-12-09):** API unit 71, API integration 136 (real PostgreSQL, scripted model), web unit 11, Playwright E2E 20 (installed Chrome, local fake model including images).

## Pending

- Phase 3 live check: add `HF_TOKEN`, register a tool-calling model under Models, press Test, then try a lookup and a confirmed change.
- Phase 5 live check: with `HF_TOKEN` set, register a chat model, make it the chat default, and send a message in Chat.
- Phase 6 live check: with `HF_TOKEN` set, add a model with the Embeddings capability (e.g. a sentence-transformers model), press Test, and watch documents turn "Searchable (keyword and meaning)".
- Live provider checks for OpenAI, Anthropic, Gemini and image models once keys exist (each: add key, register a model, Test).
- Phase 9 remainder: Dockerfiles, API listen-address settings for containers, pgvector migration and search path (test on Linux PostgreSQL), web proxy sending `X-Request-Id`. Verify the S3 backend once against LocalStack or a real bucket.
- Agent runs: usage per agent is tracked and limited through the usage tables and the Usage page; a dedicated run history with step-by-step traces and retries is not built.
- Marketing integrations (architecture only, not started).

## Blocked / decisions needed

| Item | Blocks | Needed from you |
|---|---|---|
| No `HF_TOKEN` | Live use of Phases 3, 5, 6 and 7 (built and tested with a scripted model; document keyword search already works) | Fine-grained Hugging Face token with "Make calls to Inference Providers", added to `.env` |
| No OpenAI / Anthropic / Gemini keys | Live use of those providers (adapters tested against a local fake server only) | Keys in `.env` if you want those providers |
| pgvector blocked by Smart App Control; Docker excluded on this machine | Vector index search and container builds | Nothing on this laptop; test on a Linux server or RDS |
| Push / PR | Branch `feat/phases-7-9` is local only | Your go-ahead to push |

## Notes

- Dev database contains one extra test account, `dana@company.local` (Team Member), created during the Phase 1 smoke test, and one soft-deleted project ("Screenshot Demo") from the Phase 2 visual check.
- Super Admin `admin@company.local`; its initial password is in `.env` (`BOOTSTRAP_SUPER_ADMIN_PASSWORD`). Change it in Settings after first sign-in.
- VS Build Tools are no longer needed (D10 = option B, native builds disabled) and can be uninstalled from Apps.
- Not built in Phase 2 (by design, later phases): project instructions/guidelines, documents, reference assets, conversations.
