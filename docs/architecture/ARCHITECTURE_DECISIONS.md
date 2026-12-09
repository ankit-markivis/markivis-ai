# Architecture decisions: Markivis AI Workspace (phases 7–9 and beyond)

Written 2026-12-09 after auditing the repository (phases 0–6 built, all tests passing). Earlier, smaller decisions are in [decisions.md](decisions.md) (D1–D15); this document records the stack-level choices for completing the product. Each entry: decision, why, alternatives, trade-offs, security, scaling, migration.

## Starting point (verified)

| Part | What exists |
|---|---|
| Frontend | `apps/web`: Next.js 16 (App Router), React 19, Tailwind 4. Talks to the backend only over HTTP (`/api/*` proxied to the API); server components only read the session to gate pages |
| Backend | `apps/api`: NestJS 11 modular monolith (auth, users, projects, agents, ai, guidelines, chat, documents, audit). Controller → service → Prisma |
| Data | PostgreSQL 17 (Prisma 7 migrations, hand-written CHECKs, triggers, partial indexes). Full-text GIN index for documents; vectors as `real[]` on Windows dev (D10) |
| AI | `ModelGateway` (chat, stream, embed) with one Hugging Face implementation; Admin AI tool loop (propose → confirm); chat with pinned guidelines, agents, document retrieval |
| Tests | Jest unit (40) + integration against a real test database (92), Vitest (5), Playwright E2E with a local fake model server (14) |

## AD-1 Frontend: keep Next.js as a standalone frontend application

**Decision.** Keep `apps/web` on Next.js 16. It stays a separately built and deployed application that owns no business logic and no data access.

**Why.** The prompt asks for a standalone frontend unless there is a compelling reason. The current app already behaves as one: it never touches the database, every rule lives in the API, and it calls the API only through `/api/*`. Next.js gives three concrete things the alternatives would make us rebuild: (1) the same-origin `/api` proxy, which keeps the session cookie `SameSite=Lax` + `httpOnly` with no CORS and no CSRF-token plumbing; (2) server-side session checks before a page renders (no flash of forbidden UI); (3) a tested app (14 E2E flows) that a rewrite would throw away.

**Alternatives.** Vite + React SPA with TanStack Router/Query (smaller runtime, static hosting on S3/CloudFront, but needs CORS or a separate reverse proxy for the cookie, and a rewrite of every page); Remix/React Router 7 (similar trade-offs to Next).

**Trade-offs.** A Node runtime is needed to serve the web app (one small container). Next's build is heavier than Vite's.

**Security.** Unchanged: the browser never sees provider credentials; CSP and security headers are set by the web app; the API re-checks everything.

**Scaling / migration.** The web container is stateless and scales horizontally. If a static SPA is ever preferred, the API contract (`packages/shared` types + `/api` paths) already allows a page-by-page port.

## AD-2 Backend: NestJS modular monolith, with a separate worker entry point

**Decision.** One NestJS codebase with explicit modules. Two entry points from the same build: `main.js` (HTTP API) and a worker mode (background jobs). In development both run in one process; in production they run as separate containers.

**Why.** All domains share the permission model (projects, departments, agents, guidelines). Splitting into services now would duplicate that model or add network hops to every permission check. Background work (image generation, embeddings) needs isolation from request latency, and a worker entry point gives that without a second codebase.

**Alternatives.** Microservices (no measurable benefit at this team size; more failure modes). A separate Python service (rejected in D15: Smart App Control and a second runtime).

**Module boundaries.** `auth`, `users`, `projects`, `guidelines`, `agents`, `ai` (providers, registry, pricing, usage, limits), `chat`, `documents`, `creative`, `admin` (analytics, audit viewer, health), `jobs`, `audit`, `integrations` (future marketing platforms). A module talks to another only through its exported service.

## AD-3 AI providers: one registry, adapters per provider protocol

**Decision.** Replace the single Hugging Face gateway with a provider registry. Each registered model names a provider; each provider has an adapter that declares which capabilities it supports (chat, streaming, tools, embeddings, image generation, image editing, vision). Adapters:

| Adapter | Covers | Credentials (server env only) |
|---|---|---|
| `huggingface` | HF router chat (OpenAI-compatible), feature-extraction embeddings, text-to-image and image-to-image | `HF_TOKEN` |
| `openai` | OpenAI chat, embeddings, image generation and editing | `OPENAI_API_KEY` |
| `anthropic` | Claude chat, streaming, tools, vision (Messages API) | `ANTHROPIC_API_KEY` |
| `gemini` | Gemini through Google's OpenAI-compatible endpoint | `GEMINI_API_KEY` |
| `bedrock` | Amazon Bedrock Converse API (Claude, Llama, Nova, Mistral...): chat, streaming, tools, vision. Explicit credentials only (Bedrock API key or IAM key pair), never the machine's ambient AWS credentials | `BEDROCK_API_KEY` or `BEDROCK_ACCESS_KEY_ID` + `BEDROCK_SECRET_ACCESS_KEY`, `BEDROCK_REGION` |
| `vertex` | Gemini on Google Vertex AI through its OpenAI-compatible endpoint (chat, streaming, tools, vision). Short-lived tokens minted from a service-account file | `VERTEX_PROJECT_ID`, `VERTEX_CREDENTIALS_FILE`, `VERTEX_LOCATION` |
| `openai_compatible` | LiteLLM, other gateways, local servers (Ollama, LM Studio) | `OPENAI_COMPATIBLE_BASE_URL`, `OPENAI_COMPATIBLE_API_KEY` |

The model registry stores provider + model id + capabilities. A model is offered only for capabilities its row declares **and** its adapter supports. Errors are normalized (provider name, status, short message; never the credential). Timeouts and retries (idempotent calls only, with backoff, never on 4xx) live in the adapter base.

**Why.** Provider choice is a cost/privacy/quality decision the agency should make per model, not a code change. OpenAI-compatible protocols cover most of the market with one adapter; Anthropic and image APIs differ enough to need their own.

**No silent fallback.** If a model's provider fails, the request fails with a clear error. Switching models is an explicit user or admin choice (prompt requirement: no silent changes in cost, privacy or quality).

**Alternatives.** LiteLLM proxy as the only path (a second service to run; Docker-only on this machine before); Vercel AI SDK (good TypeScript ergonomics, but ties the orchestration to its abstractions and is aimed at frontends).

**Verification.** Only the Hugging Face adapter has a configured credential path today, and `HF_TOKEN` is not set. All adapters are tested against local fake servers that speak each protocol; live verification is pending credentials and is reported as such.

## AD-4 Agent orchestration: in-house, typed tool loop

**Decision.** Keep orchestration in our code: a small runner that sends messages and tool specs to the gateway, validates every tool call (Zod), authorizes it **as the person running the agent**, executes it through the owning service, and loops with step and time limits. High-impact tools (image generation, anything that changes data or costs money beyond normal chat) create a proposal the user must approve, the pattern the Admin AI already uses.

**Why.** The hard parts here are permissions, approval and audit, not prompt chaining. They must live in our services. Frameworks (LangChain.js, LangGraph.js, Mastra) add abstractions over exactly the part we must control, and still need our permission layer underneath. The runner is a few hundred lines and is replaceable: tools are plain typed functions, so moving to a framework later means wrapping them.

**Trade-offs.** No built-in graph visualizer or checkpoint store; long multi-agent workflows would justify LangGraph later. Executions are recorded in the database (steps, tool calls, usage), which gives history and recovery points.

## AD-5 Background jobs: in-process runner with durable job rows (revised 2026-12-09)

**Decision (as built).** Image generation, edits and variations run in the API process. Each request is a `creative_jobs` row (QUEUED → RUNNING → SUCCEEDED / FAILED / CANCELLED). Limits: 2 active jobs per user, 240 s timeout, cancel by the user. On startup, rows left QUEUED or RUNNING by a crash or deploy are marked FAILED with a clear message, so nothing hangs silently. Embedding backfill also runs in-process, one run per organization at a time.

**Why the change.** One API instance serves the whole agency today. A durable row gives status, history and restart safety without a queue library. pg-boss would add a dependency and a schema for retries we do not need yet.

**Upgrade path.** When the API runs more than one instance, or jobs must survive deploys, move `CreativeService.enqueue/run` behind a queue (pg-boss on the same PostgreSQL first). The job table, API and UI stay the same.

### Original proposal (not built)

**Decision.** Use `pg-boss` (job queue stored in PostgreSQL, `SKIP LOCKED`) for image generation, image editing, creative review and embedding work. Jobs have retries with backoff, expiry, and survive restarts.

**Why.** No new infrastructure: the queue lives in the database we already back up and monitor, and it works natively on Windows. Throughput needs (tens to hundreds of jobs a minute) are far below what PostgreSQL queues handle.

**Alternatives.** BullMQ + Redis (faster, richer UI, but adds Redis to run, secure and back up; worth it only at much higher volume); a hand-written jobs table (reimplements retries, locking, expiry).

**Scaling.** Workers scale by running more worker containers. If volume outgrows PostgreSQL, the job interface stays and the backend changes to BullMQ.

## AD-6 Caching and rate limiting

**Decision.** No cache server yet. Usage quotas are enforced from the `usage_events` table (indexed by organization, scope and time), which is correct across instances. The per-minute request limiter stays in memory (per instance) until the API runs more than one instance, then moves to PostgreSQL or Redis behind the same `RateLimiter` interface.

**Why.** Nothing in the current load needs a cache; adding Redis means another stateful service to secure and back up.

## AD-7 File storage: storage adapter, local disk in development, S3 in production

**Decision.** One `ObjectStorage` interface (put, get stream, delete, size) with `LocalDiskStorage` (development, tests) and `S3Storage` (production, AWS SDK v3, server-side encryption, private bucket, no public URLs). Files are always served through the API after a permission check, never by direct bucket URL.

**Security.** Keys are random UUIDs; users never choose paths. Downloads are attachments; images are served with their sniffed type and `nosniff`.

## AD-8 Vector search: one interface, two implementations

**Decision.** Keep `real[]` + SQL ranking for Windows development (D10). Add a pgvector implementation selected by `VECTOR_BACKEND=pgvector` (vector column, HNSW index, cosine distance), used on Linux and AWS RDS. Both run the same isolation tests; the pgvector path is tested against the official `pgvector/pgvector:pg17` image through Docker, which is now available on the development machine (used for verification only, not required for daily development).

## AD-9 Observability

**Decision.** Structured JSON logs (pino) with a request id on every request (also returned as `X-Request-Id`), user/project/agent/execution ids where known, provider, duration and error class. Redaction of authorization headers, cookies, passwords, tokens and prompt/document text. Health endpoints for liveness, readiness (database) and a Super Admin system health page (database, job queue, provider reachability, recent failures). Logs go to stdout; in AWS, CloudWatch collects them.

**Alternatives.** OpenTelemetry tracing (worth adding once there are several services; the request id already correlates logs).

## AD-10 Production on AWS

**Decision (documented, not provisioned).** Containers on ECS Fargate (web, api, worker) behind an Application Load Balancer with HTTPS (ACM). RDS for PostgreSQL 17 with pgvector, Multi-AZ, automated backups. S3 for files with versioning and lifecycle rules. Secrets Manager for credentials injected as environment variables. CloudWatch logs and alarms. No paid resources are created by this project; the repository provides Dockerfiles, a production compose file for a single Linux host, and step-by-step AWS instructions.

**Alternatives.** A single EC2 host with Docker Compose (cheapest; documented as the small-start option); App Runner (simpler, less control over networking); Kubernetes (unnecessary at this scale).

## AD-11 Usage, pricing and limits

**Decision.** Every model call records a usage event (who, project, agent, model, provider, kind, tokens, images, latency, outcome, estimated cost, the price row used). Prices live in a `model_prices` table with effective dates, so historical estimates do not change when prices change. Quotas (`usage_limits`) per user, project, department or organization, per day or month, on requests, tokens, images or estimated cost, checked on the server before every model call. Model access can be restricted per role. All cost figures are labelled **estimated**; they are not provider invoices.

## AD-12 Future client workspaces and marketing integrations

**Decision.** Do not build multi-client tenancy now. Clients map to the existing `Project` (kind `CLIENT`) and organization boundaries, which already isolate documents, guidelines, agents, chats and assets in SQL. When independent client workspaces are needed, they become a new scope above projects, with the same `ProjectAccessService`-style single gate. Marketing platforms (Meta Ads, Google Ads, LinkedIn Ads, GA4, Search Console) get an `integrations` module boundary: OAuth connections stored encrypted per project, read-only tools first, and any spend-changing or publishing action only as an approval-gated proposal (the Admin AI pattern). No integration is built without its credentials and a sandbox account to test against.
