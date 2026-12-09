# CLAUDE.md

Markivis AI Workspace. pnpm monorepo: `apps/api` (NestJS 11), `apps/web` (Next.js 16), `packages/shared` (roles, permissions, Zod schemas), `packages/database` (Prisma 7). Plan and phases: `docs/architecture/system-design.md`. Status: `docs/development/progress.md`.

## Machine rules (Windows 11 dev laptop)

- Native Windows only: no Docker, no WSL, no local model weights. Use PowerShell/Windows paths in scripts.
- **Windows Smart App Control is on: locally compiled native code is blocked.** Never let pnpm build native modules (`allowBuilds: <pkg>: false`) and prefer packages that ship Windows prebuilds. pgvector (`vector.dll`) is installed but blocked: see `docs/architecture/environment-audit.md` §9.
- Ask before installing software, changing system settings, or touching other databases/services (PostgreSQL also serves nothing else yet; the LiteLLM stack in `C:\ai_agents\ideas_lab\MarkivisAI` is Docker-only and out of scope).
- Secrets live only in the git-ignored root `.env`. Never print or log them.

## Commands

```
pnpm dev | pnpm lint | pnpm typecheck | pnpm test | pnpm test:int | pnpm test:e2e
pnpm db:migrate | pnpm db:seed | scripts\db-setup.ps1
pnpm --filter @companyai/database migrate:create -- --name <name>   # then edit SQL if needed, then pnpm db:migrate
```

After `migrate:create`, read the generated SQL: Prisma emits `DROP INDEX` for hand-written indexes it cannot model (e.g. `usage_limits_one_per_target`, NULLS NOT DISTINCT). Delete those lines before applying. Put indexes Prisma can model in `schema.prisma` instead.

`packages/*` compile to `dist/`; root scripts build them first. After editing `packages/shared` or the Prisma schema, run `pnpm build:packages`.

## Code rules

- Every API route needs a session unless `@Public()`. Permission checks use `@RequirePermission(...)` (all listed required). The UI hides things for convenience only; the API decides.
- Anything project-scoped goes through `ProjectAccessService` (`require()` for one project, `allowedProjectIds()` for filters). Never trust a project id list from the client.
- Agent rights come only from `agentLevel()`/`agentAccess()` (`apps/api/src/agents/agent-access.ts`). A shared agent always runs with the **runner's** permissions, never the owner's; its tools are the closed `AGENT_TOOLS` list.
- Tenant/project scoping happens in the query (`where: { organizationId: actor.organizationId, ... }`); records outside scope are 404, not 403.
- Validate request bodies with Zod schemas from `@companyai/shared` via `ZodPipe`.
- Write audit rows with `AuditService.log(..., tx)` inside the same transaction as the change. Detail holds ids and field names only: never prompts, document text, passwords or tokens. `audit_logs` is append-only (DB trigger).
- Layering: controller (HTTP only) → service (rules, transactions) → Prisma. Model providers only through `ModelGateway` (`apps/api/src/ai/model-gateway.ts`); tests inject `ScriptedGateway` (`test/helpers.ts`), never a real provider.
- Admin AI: the model only gets tools from `AdminTools`. Change tools must stay propose-only (preview, then execute after the admin confirms) and execute through the existing services.
- Files (documents, images) are read and written only through `DocumentStorage` (`STORAGE_BACKEND` picks local disk or S3). Never use `fs` paths for user files, and never hand out bucket URLs.
- Document retrieval goes only through `DocumentSearch.search()` (`apps/api/src/documents/document-search.ts`) with project ids from `ProjectAccessService`. Retrieved text enters prompts only through the fenced documents block in `chat/chat-prompt.ts`. Any new retrieval path gets cases in `test/documents.int-spec.ts` (the cross-project leakage suite).
- File parsing runs in-process with pure-JS readers (`documents/extract.ts`; PDFs in a worker thread). No Python sidecar and no native parsers (Smart App Control).
- Which model may see project data: every model choice for a project-scoped call (chat, image, review) goes through `ModelsService` (`chatModel`, `routeChat`) or `approvedModels()`, which applies the project's approved list **and** the role filter. Embeddings too: use `DocumentSearch.embeddingModels()`, never "the organization's embedding model". Never look a model up by id alone. Routing is rule-based (`ai/routing.ts`); no model reads a prompt to route it.
- No hard-coded model IDs; the `ai_models` registry is the only source.
- Guideline context for any AI call comes only from `GuidelinesService` (`resolve()`, or `latestLayers()`/`pinnedLayers()` + the engine's `resolve` for chats, which pin versions per conversation). Precedence and platform rules live in `guideline-engine.ts`; the chat prompt layers live in `chat/chat-prompt.ts`. Streams go through `ModelGateway.stream()`. Never edit published guideline versions: write a new draft and publish it.
- Integration and E2E tests must use `DATABASE_URL_TEST` (name ends in `_test`); helpers refuse anything else.
- Update the docs in `docs/` and `docs/development/progress.md` when behaviour or decisions change.
