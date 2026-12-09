# System Design — Markivis AI Workspace (proposal, Phase 0)

Status: **approved 2026-12-03; Phases 1–4 and the agent builder (2b) implemented (Phase 3 awaits a live model token).** Decisions log: [decisions.md](decisions.md). Machine facts are in [environment-audit.md](environment-audit.md).

## 1. Shape

A modular monolith. No message broker, no Redis, no containers, no Python sidecar (document reading runs inside the API, D15).

```mermaid
flowchart LR
  B[Browser<br/>Next.js web :3000] -->|REST + SSE, httpOnly session cookie| A[NestJS API :3001]
  A -->|SQL via Prisma + raw SQL for search| P[(PostgreSQL 17<br/>full-text + vectors)]
  A -->|worker thread| X[PDF / Word / Excel / text readers]
  A -->|OpenAI protocol| G{Model gateway<br/>adapter}
  G -->|base URL = HF router| HF[Hugging Face<br/>Inference Providers]
  G -.->|base URL = LiteLLM, optional| L[LiteLLM proxy]
  A -->|image adapter| HFI[HF text-to-image]
  A --> S[[Storage adapter<br/>local disk → S3/MinIO later]]
```

Rules that shape everything:

- **The browser never sees provider tokens.** All model calls go out from the API.
- **NestJS is the only authority.** Every route checks role + project membership. The web UI only hides things for convenience.
- **The model is never trusted.** The Admin AI proposes typed actions. The backend validates them (Zod), authorizes them again, shows a preview, and executes only after confirmation. It never runs SQL the model wrote.
- **Documents are data.** Retrieved chunks go into a fenced, labelled context block, below the system and guideline layers. They can never change permissions or tools.
- **Project isolation lives in SQL.** Every retrieval query has `WHERE project_id = ANY($allowedProjectIds)`, computed by the server from membership, not by the model or the client. Tests prove cross-project retrieval returns nothing.

## 2. Monorepo

```
MarkAI/
  apps/web          Next.js 16, React 19, Tailwind 4, shadcn/ui, lucide
  apps/api          NestJS 11 (modules: auth, users, projects, guidelines, chat, models, rag, creative, agents, admin-ai, audit, usage)
  packages/shared   Zod schemas + types shared by web and api (DTOs, guideline rule schema, admin-ai tool schemas)
  packages/database Prisma schema, migrations, seed
  infrastructure/   litellm/ (config if D3 = native), database/ (pgvector build notes, backup scripts)
  storage/          documents/, generated/   (git-ignored)
  scripts/          *.ps1 dev scripts (start, reset-db, backup)
  docs/             architecture, database, api, security, development
```

`packages/ui` is skipped: shadcn copies components into `apps/web`, so a separate UI package would hold nothing that only one app uses. It can be added if a second frontend appears.

Layering inside the API: controller → service (business rules) → repository (Prisma) and provider adapters (`ModelGateway`, `ImageGateway`, `StorageAdapter`, `IngestionClient`). Controllers have no logic; services do not import HTTP or provider SDKs.

## 3. Key technical choices

| Area | Choice | Why |
|---|---|---|
| ORM / migrations | Prisma 7 + `pg` | Same as your existing portal (known, working). `vector` columns use `Unsupported("vector(N)")` and raw SQL for similarity, which is the documented pattern |
| Auth | Argon2id (`argon2` prebuild) + server-side sessions in Postgres, httpOnly SameSite=Lax cookie, strict Origin check on mutations | Revocable sessions, no JWT-in-localStorage risk, no Redis needed (D4) |
| Streaming | SSE (`text/event-stream`) | One-way token stream; simpler than WebSockets, proxies easily |
| Validation | Zod schemas in `packages/shared` | One source for web forms, API DTOs and the Admin AI's tool schemas |
| Model access | One `OpenAICompatibleGateway` with configurable base URL + key | HF router and LiteLLM both speak this protocol, so D3 is a config change |
| Model IDs | Only in `model_registry` rows, chosen by admins; code refers to capabilities (`chat`, `embedding`, `vision`, `image`) | No hard-coded model IDs |
| Rate limiting | Ported in-memory `RateLimiter` (per IP and per email on sign-in) | Single process; move to a shared store only when the API runs more than one instance (D8) |
| Files | `StorageAdapter` interface; `LocalDiskStorage` under `storage/`, files keyed by UUID, never by user filename | S3/MinIO later = new class |
| Tests | Jest (API, like the portal), Vitest (web units), Playwright (e2e), API integration tests against a real `companyai_test` DB | Isolation must be tested on real SQL, not mocks |

## 4. Guideline precedence and conflicts

Layers, from strongest to weakest:

1. **Platform security policy** (in code, not editable in chat): data isolation, tool limits, "documents are data".
2. **Global company guidelines.**
3. **Project guidelines** (common to the project).
4. **Department guidelines** (company-level, then the project's department overrides).
5. **Task guidelines** (per request).

Each rule has a `strength`: `strict` (must) or `preference` (should).

- A weaker layer **may refine** a stronger one (add detail, narrow it).
- A weaker layer **may override a `preference`** from a stronger layer. The override is shown in the resolved context and the UI.
- A weaker layer **may never override a `strict` rule.** If two `strict` rules contradict each other (same `topic` key with incompatible values, or flagged by the conflict check), the **publish is blocked** with a conflict report. Nothing is resolved silently.
- Layer 1 is never overridden.

Conflict detection: deterministic first (same `topic` key + different value, e.g. `brand.color.primary`), then an optional LLM review that only *flags* possible semantic conflicts for a human.

Conversation pinning: `conversation_context` stores the exact `guideline_version_id`s used. A banner shows "Guidelines v3 (v4 available) → Refresh context".

## 5. ERD

```mermaid
erDiagram
  organizations ||--o{ users : has
  organizations ||--o{ departments : has
  organizations ||--o{ projects : owns
  users ||--o{ user_roles : has
  roles ||--o{ user_roles : grants
  roles ||--o{ role_permissions : has
  permissions ||--o{ role_permissions : in
  users ||--o{ user_departments : in
  departments ||--o{ user_departments : has
  users ||--o{ sessions : has

  projects ||--o{ project_members : has
  users ||--o{ project_members : joins
  projects ||--o{ project_departments : uses
  departments ||--o{ project_departments : assigned

  projects |o--o{ guidelines : "scoped (null = global)"
  departments |o--o{ guidelines : "scoped (optional)"
  guidelines ||--o{ guideline_versions : "immutable versions"
  guideline_versions ||--o{ guideline_sections : has
  guideline_sections ||--o{ guideline_rules : has
  guideline_rules }o--o{ project_documents : "source refs"

  projects |o--o{ project_documents : has
  project_documents ||--o{ document_versions : has
  document_versions ||--o{ document_chunks : "chunks + embedding"

  users ||--o{ conversations : owns
  projects |o--o{ conversations : "project chat"
  conversations ||--o{ messages : has
  conversations ||--o{ conversation_context : "pinned guideline versions"
  guideline_versions ||--o{ conversation_context : pinned
  messages ||--o{ message_citations : cites
  document_chunks ||--o{ message_citations : cited

  model_registry ||--o{ model_permissions : "allowed for role/dept/project"
  model_registry ||--o{ ai_usage_logs : used
  users ||--o{ ai_usage_logs : made

  projects |o--o{ generated_assets : has
  users ||--o{ generated_assets : made

  agents ||--o{ agent_tools : "allowed tools"
  agents ||--o{ agent_access : "projects / depts"

  users ||--o{ admin_actions : "proposed / confirmed"
  users ||--o{ audit_logs : actor
```

Notes:

- UUID v7 primary keys (time-ordered, good index locality). `created_at`/`updated_at` on every table, `deleted_at` only where a user can delete and we must keep history (projects, documents, conversations, users). Guideline versions and audit logs are never deleted.
- `guideline_versions` is insert-only: `status` goes `draft → published → superseded`. A partial unique index allows **one published version per guideline**. Publishing runs in one transaction: supersede the old version, publish the new one, write `audit_logs`.
- `document_chunks` carries a copy of `organization_id`, `project_id`, `department_id` so the vector query filters on indexed columns without joins. A composite FK `(project_id, document_version_id)` keeps the copy consistent.
- `admin_actions`: one row per Admin AI proposal: `tool_name`, validated `payload` (jsonb), `preview`, `status` (`proposed/confirmed/rejected/failed`), `confirmed_by`, result. This is the approval workflow and also an audit trail.
- `audit_logs`: who, what, target, before/after hashes or summaries. **No prompt or document text.**
- Added beyond the requested list: `organizations` (tenant root), `sessions`, `role_permissions`, `user_departments`, `project_departments`, `document_versions`, `message_citations`, `agents`/`agent_tools`/`agent_access`. Each one replaces a jsonb blob that would otherwise hide a relation.
- Full column-level schema goes in `docs/database/schema.md` with the Phase 1 migration.

## 6. Phased plan

| Phase | Delivers | Exit test |
|---|---|---|
| **1 Foundation** | Monorepo, PG 17 + pgvector extension enabled, Prisma migrations for identity tables (orgs, users, roles, permissions, departments, sessions, audit_logs), seed Super Admin from env, Argon2id login/logout, session + CSRF, RBAC guard, app shell with nav for the 5 experiences (placeholders clearly labelled), light/dark | Unit: password hashing, guard decisions. Integration: login, wrong password, locked routes 401/403. Playwright: sign in, see role-appropriate nav |
| 2 Projects | Projects, members, project admins, departments, project-scoped guard | Integration: non-member gets 404 on every project route |
| 2b Agent builder (added) | Build, share (people / project / department, USE or EDIT), version and restore agents; they run from Phase 5 with the runner's permissions | Integration: unshared agent 404; access revoked on leaving a project/department; only the owner shares |
| 3 Super Admin AI | Admin chat, typed tool registry (Zod), propose → preview → confirm → execute → audit | A model-proposed action without confirmation never writes; non-super-admin gets 403 |
| 4 Guideline engine | Structured rules, versions, diff, conflict check, publish, context resolver | Strict-vs-strict conflict blocks publish; old versions intact |
| 5 Team chat ✔ | Chat models + default, gateway streaming, SSE with Stop, history, project/department guideline context pinned per conversation with a refresh banner, task instructions, agents runnable (own model, runner's permissions) | Streaming e2e; token never in browser bundle or responses |
| 6 RAG ✔ | Upload validation, in-API extraction (PDF, Word, Excel, text) and chunking, keyword + semantic retrieval, project chat sources, citations | **Cross-project leakage test suite** |
| 7 Creative Studio | Image gen/edit adapter, vision feedback, brand-aware prompt builder, guideline review step, asset library | Assets stored per project; access checked |
| 8 Admin & analytics | Users, models, usage dashboards, audit viewer, rate limits | — |
| 9 Production | Backups (`pg_dump` scripts), structured logs, security review, deployment doc (Linux server) | — |

## 7. Decisions needed before Phase 1

- **D1 — New repo or extend `markivs-ai-portal`?** The portal already has auth, audit, gateway, usage and chat UI on the same stack, but it is Docker-based and has no projects, guidelines or RAG. *Recommendation:* new monorepo in `MarkAI` as specified, **porting** proven pieces from the portal (auth/session code, gateway client, audit) instead of rewriting them, so the Docker dependency does not come along.
- **D2 — Approve installs I1–I3** (PostgreSQL 17, VS Build Tools C++, pgvector build). *Recommendation:* yes; it is the only official native route.
- **D3 — LiteLLM.** Your LiteLLM is Docker + OpenRouter. Options: (a) call the HF router directly now through the OpenAI-compatible adapter and add LiteLLM later; (b) install LiteLLM natively in a venv (unverified on Python 3.14); (c) start the existing Docker stack when real calls are needed. Not needed until Phase 5. *Recommendation:* (a) now, revisit at Phase 5.
- **D4 — HF token.** Create a fine-grained token with "Make calls to Inference Providers" before Phase 5.
