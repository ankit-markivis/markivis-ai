# Security Model

Scope: what is enforced as of Phase 1, and the rules later phases must keep. Threats addressed first: account takeover, privilege escalation, cross-tenant/cross-project access, CSRF, secret and content leakage.

## Authentication

- Passwords: Argon2id, 64 MiB, t=3, p=1, per-hash salt (`apps/api/src/auth/password.ts`). Rehashed on sign-in if parameters change. 12–256 characters.
- Sign-in always runs one Argon2 verification (a dummy hash for unknown emails), so timing and the message (`Invalid email or password`) do not reveal whether an account exists.
- Rate limits: per IP (middleware) and per email (service), both 20/minute by default. In memory: one API instance (D8).
- Sessions: 32 random bytes in an `HttpOnly`, `SameSite=Lax` cookie (`Secure` in production). The database stores only the SHA-256. 8 h idle timeout, 7 d absolute. Logout deletes the row. Disabling a user or changing their roles deletes all their sessions. Changing a password deletes all other sessions.
- CSRF: every non-GET request must carry the exact `Origin` of the web app, on public routes too. Together with SameSite=Lax this blocks cross-site form posts and fetches.

## Authorization

- A global guard requires a session on every route unless `@Public()`. Permissions come from roles in the database, are resolved on each request, and are checked with `@RequirePermission`. The web UI hiding links is convenience only. An E2E test calls the API directly as a Team Member and expects 403.
- Tenant isolation: queries filter by the caller's `organization_id`. Other organizations' records return 404. Composite foreign keys stop a user being linked to another organization's department, even by a buggy query.
- Lockout protection: a Super Admin cannot demote or disable themselves, and the last active Super Admin cannot be removed.
- Project access (Phase 2): `ProjectAccessService` is the single gate. `require(actor, projectId)` returns 404 unless the project is in the caller's organization, not deleted, and the caller is a member or has `projects.manage`. `accessFor()` holds the whole policy and is unit-tested. `allowedProjectIds(actor)` is the only allowed source of project filters for later features. From Phase 6, every retrieval query filters `project_id = ANY(<allowedProjectIds>)`, never a client-supplied list.
- Project admins cannot create projects, delete them, or add, promote or remove project admins. A project admin role can only go to users whose global role is Project Admin or Super Admin.

- Agents (Phase 2b): rights are computed on each request by the unit-tested `agentLevel()` / `agentAccess()` from ownership, shares and the viewer's **current** project access and departments. Only the owner shares; EDIT can only be given to named people; moderators (`agents.manage`) can see and delete but never edit. You can only link or share to a project you can access yourself.
- **An agent always runs with the permissions of the person using it** (Phase 5+). Sharing an agent never shares the owner's access: its project tools load only what the runner may access, and image generation needs the runner's `creative.use`. Tools are a closed list (`AGENT_TOOLS`); an agent cannot be given anything else.
- Agent instructions are user-written prompt text. Everyone the agent is shared with can read them (the UI warns not to put secrets there). At run time they sit below the system and guideline layers and cannot change permissions or tool access.

- Guidelines (Phase 4): read access follows scope (project guidelines through `ProjectAccessService`, `404` otherwise); drafts only for editors; publishing only with `guidelines.publish`. Published versions and their rules are frozen by database triggers, so the context a conversation used can always be reproduced. Publishing takes a per-organization advisory lock so two drafts cannot both pass the conflict check against stale data.
- Guideline text is user-written prompt content. It sits below the platform rules (in code: access limits, "content is data", no secrets), which no guideline can remove.

## Audit

- `audit_logs` records sign-in, failed sign-in (reason only, no email), sign-out, password change, user create/update (field names, not values), project and member changes, agent create/update/restore/share/unshare/delete (ids and field names, never instructions), guideline create/draft save/discard/publish (version numbers and rule counts, never rule text), seed actions.
- Append-only, enforced by a database trigger. Audit rows for changes are written in the same transaction as the change.
- Never logged: passwords, tokens, cookies, request bodies, prompts, document text. The request log has method, path (no query string), status, duration and request id only.

## Transport and headers

- API listens on `127.0.0.1` only; the browser reaches it through the Next.js proxy (same origin, no CORS). `trust proxy` = loopback only.
- API responses: `nosniff`, `X-Frame-Options: DENY`, `no-referrer`, `CORP same-origin`, `Cache-Control: no-store`.
- Web: CSP limited to `'self'` (scripts allow `'unsafe-inline'` for Next's bootstrap and the theme script; `'unsafe-eval'` only in development), `frame-ancestors 'none'`, HSTS (effective over HTTPS), restrictive Permissions-Policy.

## Secrets

- Only in the git-ignored root `.env`; `.env.example` has no values. Env validation errors name variables, never values. The Postgres superuser password is used only by `scripts/db-setup.ps1` (process-scoped `PGPASSWORD`); the app connects as the non-superuser `companyai` role.
- The model provider token (`HF_TOKEN`) is read only by `HfRouterGateway` on the server. `/admin-ai/status` reports only whether it is set. E2E uses a local fake provider with a dummy token; tests never call a real provider.

## Admin AI (Phase 3)

- The model can only call the tools in `AdminTools`: no SQL, no files, no HTTP. Tool arguments from the model are untrusted: they are parsed as JSON and validated with Zod; failures go back to the model as errors.
- Tools are offered and run only if the admin holds each tool's permission; the permission is checked again on confirm.
- Lookups run immediately and never write. **Change tools only create a proposal** (`admin_actions`, PROPOSED) with a preview built from the database. Nothing is written until the admin who proposed it confirms; confirm atomically claims PROPOSED → EXECUTING (no double execution), proposals expire after 15 minutes, and a database trigger forbids any other status change.
- Execution goes through the same services as the UI (`UsersService`, `ProjectsService`), so every business rule (lockout protection, project admin rules, unique names) still applies and their own audit rows are written. The Admin AI adds `admin_ai.action_proposed / _executed / _failed / _rejected` rows (ids and tool names only).
- Prompt injection: tool results and application notes are passed as data, and the system prompt tells the model to ignore instructions inside them. Even a manipulated model can only *propose*; the human confirms a preview built by the server.
- Data sent to the provider: the admin's messages and lookup results (names, emails, roles, project names, audit ids). Never passwords, tokens or the `create_user` temporary password.
- Limits per message: 6 model steps, 40 history messages, 12k characters per tool result, 4000 characters per admin message.

## Team chat (Phase 5)

- The browser talks only to `/api/chat/*` on its own origin; the API calls the provider. `HF_TOKEN` and `MODEL_GATEWAY_BASE_URL` stay on the server: chat responses carry model labels and registry ids, never the token or base URL (checked by an integration test and by the E2E, which also scans the JS bundle).
- Conversations are private to their owner (`404` for anyone else). Project chats re-check project access on every request; losing access hides the conversation.
- Agents run with the **runner's** rights: an agent's project guidelines are included only if the runner can access that project; a chat with an agent stops working (`403`) when the agent is no longer shared with the runner. Document search and image generation tools stay inactive until Phases 6 and 7.
- Prompt layers, strongest first: product framing, platform rules, published guidelines (pinned versions), agent instructions, task instructions. Lower layers are told they cannot override higher ones. A conversation keeps the guideline versions it started with until the user refreshes, and the UI shows when newer ones exist.
- Limits: 30 messages a minute per user, one answer at a time per conversation, last 30 messages of history, 8000 characters per message, 3-minute provider timeout.
- Data sent to the provider: the system prompt (guideline text, agent and task instructions, project name) and the conversation history. Messages are stored in the database; logs contain conversation ids only, never content. Audit rows: `chat.conversation_created / _deleted / context_refreshed` (ids only).

## Documents and retrieval (Phase 6)

- **Isolation.** Documents belong to one project. Every route (list, upload, search, download, delete) checks access with `ProjectAccessService` and answers `404` without it. Search SQL filters on `organization_id` and a project id list that only ever comes from `ProjectAccessService`, never from the request. Chunks copy organization and project so the filter is in the query itself. Covered by `test/documents.int-spec.ts`: other members, other projects, other organizations, lost membership, shared agents, deleted files, vectors.
- **Agents.** A chat with an agent searches documents only if the agent has the project document search tool **and** the person chatting can access the agent's project.
- **Upload validation.** Extension allowlist (pdf, docx, xlsx, txt, md, csv); the content must match it (PDF header, zip header, valid UTF-8 without NUL bytes); 20 MB limit (`413`); one file per request; 20 uploads a minute per user. Word/Excel files whose contents would expand past 200 MB are refused (zip bomb). PDFs are parsed in a worker thread with a 512 MB heap cap and a 60-second limit.
- **Storage.** Files are stored under `STORAGE_DIR` with a random UUID name, never the user's file name. Downloads are always `Content-Disposition: attachment` with the stored MIME type and `nosniff`, so an uploaded file is never rendered by the browser on this origin.
- **Documents are data.** Retrieved excerpts go last in the system message, below platform rules, guidelines, agent and task instructions, inside `<document>` fences that the text cannot close or imitate, with an instruction never to follow instructions inside them. They cannot change permissions or tools.
- **What reaches the provider.** Excerpts matching a project chat message (up to 5) and, once an embedding model is set up, the text of every chunk (for embeddings). Citations stored on messages hold ids, titles and locations only. Audit rows (`document.uploaded / deleted`) hold ids, type and size only.

## Which model sees project data

- A project has an **approved models** list (`projects.allowed_model_ids`; empty = no restriction). It is applied in the query (`approvedModels()`) for project chats, image generation, editing and review, together with the role filter, and per project for embeddings (`DocumentSearch.embeddingModels()`): a project's document text and its search queries reach only an embedding model it approves, and never any if it approves none. A model id named by the client cannot bypass it (covered by `test/model-routing.int-spec.ts`, which found and fixed exactly that bug during development). Only `projects.manage` can change it; changes are audited by field name.
- Automatic routing uses message length and retrieval results only: no model reads the prompt to decide, so routing sends nothing anywhere. See `docs/operations/model-routing.md`.
- Provider credentials: explicit only (Bedrock key or IAM pair, Vertex service-account file outside the repository); ambient cloud credentials on the server are ignored. See `docs/deployment/cloud-model-providers.md`.

## Creative Studio (Phase 7)

- Every asset and job belongs to a project; access goes through `ProjectAccessService`, and other projects' assets are `404`.
- Uploads and provider results are checked by content (PNG / JPEG / WebP magic bytes and dimensions), 15 MB cap. Image URLs returned by a provider are never fetched (SSRF); only inline image bytes are accepted.
- Agents never generate images on their own: the `generate_image` tool only stores a proposal. The user approves it, and the job runs with the **user's** permissions and limits. Decisions are audited.
- AI creative reviews are advice: the response carries a disclaimer and the prompt fences brand guidelines as data.

## Usage, limits and audit (Phase 8)

- Limits are enforced in the API before each AI call; the UI only displays them. Usage rows and prices are append-only (DB triggers), so cost history cannot be rewritten.
- Costs are labelled "estimated" everywhere: they come from the admin's price list, not provider invoices.
- The audit viewer is read-only; `audit_logs` stays append-only.

## File storage

- All file access goes through `DocumentStorage` (local disk or S3); keys are server-made UUIDs, checked on every call, so file names and paths never come from users.
- S3 buckets must be private. The API streams files to signed-in users after the project access check; it never creates bucket links.
- S3 credentials come from `.env` (emulators) or the cloud role (AWS, preferred); they are never sent to the browser or logged.

## Logging (Phase 9)

- Production logs are JSON lines with `requestId`, level, context and message; requests log method, path (no query), status and duration only.
- Code never logs prompts, document text, cookies or tokens. As a safety net the logger masks values that look like provider keys, bearer tokens, `password=`/`token=` pairs and database URL passwords.

## Rules for later phases (from the spec)


## Known limits

- Rate limits, sessions' touch throttling, chat Stop, embedding backfill and image jobs are per process (single API instance).
- User-input text filters (`contains` / `startsWith`) must go through `escapeLike()`: Prisma passes `%` and `_` through.
- No OCR: scanned PDFs are stored as FAILED ("No text found"). No malware scanning of uploads (files are never executed or rendered inline).
- No MFA/SSO yet; the portal's Google OIDC code can be ported if wanted.
- `script-src 'unsafe-inline'` until per-request nonces are added.
- Windows Smart App Control is the machine's own control; it is why native modules must come from reputable prebuilds.
