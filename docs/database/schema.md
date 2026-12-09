# Database Schema

PostgreSQL 17. Prisma 7 schema: [packages/database/prisma/schema.prisma](../../packages/database/prisma/schema.prisma). Migrations: `packages/database/prisma/migrations`. Full future ERD: [system-design.md §5](../architecture/system-design.md#5-erd).

Conventions: UUIDv7 primary keys (`uuid` type), snake_case names, `timestamptz(3)`, `created_at`/`updated_at` everywhere, `deleted_at` only where history must survive a delete.

## Phase 1 tables

| Table | Purpose | Key constraints |
|---|---|---|
| `organizations` | Tenant root | `slug` unique |
| `users` | Accounts | `email` unique, **CHECK email = lower(email)**; `(organization_id, id)` unique (target of composite FKs); soft delete |
| `roles` | `SUPER_ADMIN`, `PROJECT_ADMIN`, `TEAM_MEMBER` | `key` unique |
| `permissions` | Permission keys (see `PERMISSIONS` in `packages/shared`) | `key` unique |
| `role_permissions` | Grants | PK `(role_id, permission_id)`; cascade on role/permission delete |
| `user_roles` | Role assignment, with who assigned it | PK `(user_id, role_id)`; role delete restricted |
| `departments` | Per-organization departments (7 seeded) | `(organization_id, key)` unique; soft delete |
| `user_departments` | Membership | **Composite FKs `(organization_id, user_id)` and `(organization_id, department_id)`**: a user can only join a department of their own organization |
| `sessions` | Server-side sessions | `token_hash` (SHA-256) unique; indexes on `user_id`, `expires_at` |
| `audit_logs` | Who did what | **Append-only: trigger rejects UPDATE and DELETE**; indexes on time, actor, target, org |

Hand-written SQL (in the `init` migration, because Prisma cannot express it): the email CHECK and the audit trigger.

## Phase 2 tables (migration `projects`)

| Table | Purpose | Key constraints |
|---|---|---|
| `projects` | Client or internal project: `name`, `kind` (CLIENT/INTERNAL), `client_name`, `description`, `status` (ACTIVE/ON_HOLD/COMPLETED/ARCHIVED), `created_by_id` | **Partial unique index on `(organization_id, lower(name)) WHERE deleted_at IS NULL`**; `(organization_id, id)` unique; soft delete |
| `project_members` | Membership with per-project `role` (ADMIN/MEMBER) and `added_by_id` | PK `(project_id, user_id)`; **composite FKs `(organization_id, project_id)` and `(organization_id, user_id)`**, so members always belong to the project's organization |
| `project_departments` | Departments assigned to a project | PK `(project_id, department_id)`; composite FKs through `organization_id` |

Not stored yet: project guidelines (Phase 4), documents and reference assets (Phase 6), conversations (Phase 5).

## Phase 2b tables (migration `agents`)

| Table | Purpose | Key constraints |
|---|---|---|
| `agents` | Team-built agent: `owner_id`, `name`, `description`, `instructions`, `conversation_starters[]`, optional `project_id`, `tools[]` (keys from `AGENT_TOOLS` in shared), `current_version` | Composite FKs `(organization_id, owner_id)` and `(organization_id, project_id)`; soft delete |
| `agent_versions` | Immutable JSON snapshot of every saved state, with `edited_by_id` | PK `(agent_id, version)` (also stops two concurrent edits from the same base); **trigger rejects UPDATE** |
| `agent_shares` | Who an agent is shared with: `target_type` USER / PROJECT / DEPARTMENT, `permission` USE / EDIT | **CHECK exactly one target column set, matching `target_type`**; **CHECK EDIT only for USER**; unique per (agent, target); composite FKs through `organization_id`; cascade on target delete |

Hand-written SQL in the `agents` migration: the two CHECKs and the version trigger. The model is not stored yet (Phase 5 model registry).

## Phase 3 tables (migration `admin_ai`)

| Table | Purpose | Key constraints |
|---|---|---|
| `ai_models` | Model registry (minimal; extended in Phase 5): `provider`, `model_id` (Hugging Face id, e.g. `org/model:provider`), `label`, `capabilities[]` (CHAT/TOOLS/VISION/IMAGE), `enabled`, `is_admin_ai` | Unique `(organization_id, model_id)`; **partial unique index: one `is_admin_ai` per organization** |
| `admin_conversations` | A Super Admin's private Admin AI conversation | Composite FK `(organization_id, user_id)` |
| `admin_messages` | USER / ASSISTANT (with `tool_calls`) / TOOL (`tool_call_id`) / NOTE (written by the app, e.g. "action executed") | Cascade with the conversation |
| `admin_actions` | A change the model proposed: `tool`, validated `input`, `preview`, `status`, `result` or `error`, `expires_at` (15 min) | **Trigger allows only PROPOSED → EXECUTING/REJECTED and EXECUTING → EXECUTED/FAILED**; composite FK to the proposer |

The temporary password from `create_user` is never stored (not in `result`, messages or audit).

## Phase 4 tables (migration `guidelines`)

| Table | Purpose | Key constraints |
|---|---|---|
| `guidelines` | One guideline document per scope target: `scope` GLOBAL / PROJECT / DEPARTMENT / PROJECT_DEPARTMENT, `project_id`, `department_id`, `title` | **CHECK scope shape** (which ids must be set); **unique index on (organization, scope, project, department)**; composite FKs through `organization_id` |
| `guideline_versions` | `version`, `status` DRAFT / PUBLISHED / SUPERSEDED, `note`, who created and published it | Unique `(guideline_id, version)`; **partial unique indexes: one DRAFT and one PUBLISHED per guideline**; **trigger: only DRAFT → PUBLISHED → SUPERSEDED, only drafts can be edited or deleted** |
| `guideline_rules` | `position`, `section`, optional `topic` + `value` (used for conflict checks), `strength` STRICT / PREFERENCE, `statement` | **Trigger: rules change only while their version is a DRAFT** |

Design note: sections are a field on the rule rather than a separate table (one level of grouping is all the UI and resolver need).

## Phase 5 tables (migration `chat`)

| Table | Purpose | Key constraints |
|---|---|---|
| `ai_models.tier` | `LIGHT` / `STANDARD` (default) / `ADVANCED`: routing hint for chats where nobody picked a model | — |
| `projects.allowed_model_ids` | Models the project may use (chat and image); empty = no restriction. Changed only by `projects.manage` | uuid[]; checked against `ai_models` of the organization in the API |
| `chat_messages.route_reason` | Why a model answered: `chosen`, `agent`, `short`, `long`, `default` (a code, never text) | nullable |
| `ai_models.is_chat_default` | The model new chats use when none is chosen | **Partial unique index: one chat default per organization** |
| `agents.model_id` | The agent's model; null = chat default | FK to `ai_models`, `ON DELETE SET NULL` |
| `conversations` | A user's chat: `user_id`, optional `project_id` and `agent_id`, `model_id` (null = default), `title`, `instructions` (task instructions), `deleted_at` | Composite FKs through `organization_id`; model `SET NULL` on delete |
| `chat_messages` | `role` USER / ASSISTANT, `content`, `status` COMPLETE / STREAMING / FAILED / STOPPED, `model` (the provider model id used, kept as text), `error`, `prompt_tokens`, `completion_tokens` | Cascade with the conversation |
| `conversation_guidelines` | The guideline versions a conversation uses (pinned at start, replaced on refresh) | PK `(conversation_id, guideline_version_id)`; version FK `RESTRICT` (published versions are never deleted anyway) |

## Seed

`pnpm db:seed` (idempotent): makes roles, permissions and grants match `@companyai/shared` exactly (removes stale grants), creates the organization (`ORG_NAME`) and default departments, and creates the first Super Admin from `BOOTSTRAP_SUPER_ADMIN_*` only if that email does not exist. It never changes an existing user.

## Roles → permissions (defaults)

| Permission | Super Admin | Project Admin | Team Member |
|---|:-:|:-:|:-:|
| users.read | ✓ | ✓ | |
| users.manage, admin_ai.use, projects.manage, guidelines.publish, models.manage, analytics.read, audit.read | ✓ | | |
| guidelines.propose, creative.use | ✓ | ✓ | |
| chat.use, documents.upload, agents.create | ✓ | ✓ | ✓ |
| agents.manage (moderation: see and delete any agent) | ✓ | | |

Project-level rights come from `project_members` (see the security model): `projects.manage` = everything in the organization; project ADMIN = edit the project and manage MEMBERs; MEMBER = read. Only users with the global Project Admin or Super Admin role can be made project ADMIN.

## Databases and roles

| Name | Use |
|---|---|
| `companyai` | Development |
| `companyai_test` | Integration + E2E tests (wiped by tests) |
| role `companyai` | Owns both; `LOGIN CREATEDB` (CREATEDB only so `prisma migrate dev` can make its shadow DB on this dev machine). Not superuser |

`scripts/db-setup.ps1` creates them and tries to enable `vector` (blocked on this machine, see the environment audit §9).

## Phase 6 tables (migration `documents`)

| Table | Purpose | Key constraints |
|---|---|---|
| `documents` | One uploaded file in a project: `title` (original name, display only), `mime_type`, `size_bytes`, `storage_key` (random UUID file name under `STORAGE_DIR`), `sha256`, `status` PROCESSING / READY / FAILED, `error`, `chunk_count`, `deleted_at` | Composite FKs through `organization_id`; unique `storage_key`; unique `(project_id, id)`; **CHECK size > 0** |
| `document_chunks` | Searchable pieces (~1200 characters, small overlap): `content`, `location` ("page 3", "sheet Budget"), copies of `organization_id` and `project_id` for filtering, `embedding real[]` (unit length) and `embedding_model` | FK `(project_id, document_id)` → documents, cascade; unique `(document_id, position)`; **GIN index on `to_tsvector('english', content)`** |
| `chat_messages.citations` | JSON `[{ n, documentId, title, location }]`: the sources an answer cites | — |
| `ModelCapability` | New value `EMBEDDING` | — |

Deleting a document soft-deletes the row, hard-deletes its chunks and removes the file.

## Phase 8 tables (migrations `usage_limits`, `usage_guards`, `restore_usage_indexes`)

| Table | Purpose | Key constraints |
|---|---|---|
| `usage_events` | One row per AI call: organization, user, department, project, agent, model, provider, kind (CHAT, ADMIN_AI, EMBEDDING, IMAGE, REVIEW, MODEL_TEST), outcome, tokens, images, latency, `estimated_cost` + currency (computed at record time from the active price), error code (never the message) | **Append-only trigger** (the only allowed change is FK SET NULL from a cascade); CHECKs on non-negative numbers; index `usage_events_org_kind_created` |
| `model_prices` | Effective-dated prices per model: input/output per million tokens, per image, currency | Immutable rows (trigger); a price change is a new row |
| `usage_limits` | Caps: scope ORGANIZATION / USER / DEPARTMENT / PROJECT, `target_id` (null USER = default per person), metric REQUESTS / TOKENS / IMAGES / COST, period DAY / MONTH, amount | Unique `(organization_id, scope, target_id, metric, period)` **NULLS NOT DISTINCT** (hand-written index `usage_limits_one_per_target`: Prisma cannot model it and emits a DROP for it in every new migration; delete that line) |
| `ai_models.provider`, `ai_models.allowed_roles` | Provider per model; role keys allowed to use it (empty = every role) | — |

## Phase 7 tables (migrations `creative_studio`, `chat_feedback`)

| Table | Purpose | Key constraints |
|---|---|---|
| `creative_assets` | One image in a project library: kind GENERATED / EDITED / VARIATION / UPLOADED, `storage_key`, mime type, size, width, height, sha256, title, prompt, params (brand context, guideline versions), model, tags, latest `review` (JSON), version chain `parent_id` / `root_id` / `version`, `archived`, `deleted_at` | Composite FKs through organization and project; CHECKs on size and dimensions; partial library index on live assets; **GIN full-text index on title and prompt** |
| `creative_jobs` | Durable job row per request: kind, status QUEUED / RUNNING / SUCCEEDED / FAILED / CANCELLED, prompt, params, model, source and result asset, error, timestamps | Jobs still QUEUED or RUNNING at startup are marked FAILED (the runner is in-process) |
| `chat_messages.proposal` | JSON: an action an agent proposed (`generate_image`), with PENDING / APPROVED / REJECTED and the job id | Decided once (atomic claim) |
| `chat_messages.feedback` | UP / DOWN rating of an answer by the conversation owner | — |

## pgvector note (server)

On Windows dev, vectors are `real[]` ranked in SQL (D10). On the Linux server they move to a pgvector column with an HNSW index. `vector` is not a trusted extension, so only the superuser can create it, and Prisma's shadow database will not have it. Vector migrations will need `shadowDatabaseUrl` pointing at a superuser-prepared shadow DB, or hand-applied SQL.
