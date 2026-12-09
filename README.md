# Markivis AI Workspace

Internal, multi-user, multi-project AI workspace for the agency: project-aware chat, guideline engine, RAG, Creative Studio and a Super Admin AI control plane. Runs natively on Windows 11 (no Docker, no WSL); designed to move to a private Linux server later.

**Status:** Phases 1–8 built and tested; Phase 9 partly done (logs, backups, AWS design). No live AI provider has been tested yet (no keys on the dev machine). See [docs/development/progress.md](docs/development/progress.md).

## Requirements (already on the dev machine)

- Node.js 22+ (24 used), pnpm 12
- PostgreSQL 17 as a Windows service on port 5432 ([environment audit](docs/architecture/environment-audit.md))
- Google Chrome (end-to-end tests drive it)

## First-time setup

```powershell
Copy-Item .env.example .env          # then fill in the values (see comments in the file)
pnpm install
powershell -ExecutionPolicy Bypass -File scripts\db-setup.ps1   # app role, companyai + companyai_test DBs (idempotent)
pnpm db:migrate                      # apply migrations to DATABASE_URL
pnpm db:seed                         # roles, permissions, departments, first Super Admin (idempotent)
```

## Run

```powershell
pnpm dev
```

| URL | What |
|---|---|
| http://localhost:3000 | Web app (sign in with `BOOTSTRAP_SUPER_ADMIN_EMAIL` / `_PASSWORD` from `.env`, then change the password in Settings) |
| http://127.0.0.1:3001/health/ready | API readiness (database check) |

The browser only talks to the web app; Next.js proxies `/api/*` to the API (same origin, no CORS). The API listens on loopback only.

## Test

```powershell
pnpm lint; pnpm typecheck
pnpm test        # unit tests (API: Jest, web: Vitest)
pnpm test:int    # API integration tests against companyai_test (real PostgreSQL)
pnpm test:e2e    # Playwright in installed Chrome; starts its own API :3101 + web :3100 on companyai_test
```

Test commands refuse to run against any database whose name does not end in `_test`.

## Layout

```
apps/api            NestJS 11 API: auth, projects, agents, guidelines, chat, documents/RAG, Creative Studio, usage, audit
apps/web            Next.js 16, React 19, Tailwind 4, lucide
packages/shared     Roles, permissions, Zod schemas shared by web and API
packages/database   Prisma 7 schema, migrations, client factory
scripts/            PowerShell: db-setup.ps1, backup.ps1, restore.ps1
storage/            Local private file storage (git-ignored)
docs/               Architecture, database, API, security, progress
```

## Docs

- [System design, ERD, phased plan](docs/architecture/system-design.md)
- [Environment audit](docs/architecture/environment-audit.md) and [decisions](docs/architecture/decisions.md)
- [Database schema](docs/database/schema.md), [API reference](docs/api/api-reference.md), [Security model](docs/security/security-model.md)
- [Storage backends (local or S3)](docs/operations/storage.md)
- [Architecture decisions](docs/architecture/ARCHITECTURE_DECISIONS.md), [AWS deployment design](docs/deployment/aws.md), [Operations runbook](docs/operations/runbook.md), [Testing](docs/testing/testing.md)
