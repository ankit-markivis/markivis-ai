# Environment Audit — Phase 0

Date: 2026-12-03. Machine inspected read-only. **Nothing has been installed or modified.**

## 1. Machine

| Item | Found | Note |
|---|---|---|
| OS | Windows 11 Home Single Language 10.0.26300, 64-bit | OK |
| CPU | AMD Ryzen 5 7530U (6C/12T) | OK for Node/Nest/Postgres dev |
| RAM | 15.4 GB total, **0.5 GB free at audit time** | Chrome ≈ 6.2 GB, VS Code ≈ 4.4 GB, Edge WebView ≈ 1.2 GB. See risk R1 |
| GPU | Integrated Radeon | Not used for inference (per rules) |
| Disk C: | 151.6 GB free | Enough. Planned installs ≈ 8 GB worst case |

## 2. Installed tools

| Tool | Version / location | Verdict |
|---|---|---|
| Node.js | v24.22.1 (`C:\Program Files\nodejs`) | Reuse. Next 16 / Nest 11 support it |
| npm | 11.19.1 | Reuse |
| pnpm | 12.6.0 (global via npm) | Reuse; workspaces supported |
| corepack | present | Not needed |
| Python | 3.14.3 (`...\Programs\Python\Python314`); `py` launcher lists only 3.14 | Reuse, in a project venv. See R4 |
| pip / venv | pip present; `venv` + OpenSSL 3.0.18 OK | Reuse |
| Git | 2.53.0.windows.2 | Reuse |
| PostgreSQL | **Not installed natively.** No service, no `psql`/`pg_config`, nothing on 5432 | Must install (see §5) |
| pgvector | Only inside Docker images (see §3) | Must build natively (see §5) |
| VS C++ Build Tools | **Not installed** (`vswhere` absent, no `cl`, no `cmake`) | Needed once to compile pgvector |
| LiteLLM | **Not installed natively** (no pip package, no CLI, no process, nothing on :4000) | Exists only in Docker (§3) |
| Docker Desktop | 29.5.2 installed, engine **stopped** | Present but **not used** (per rules) |
| WSL | distros `docker-desktop`, `Ubuntu`, both stopped | Not used (per rules) |
| Python packages (global) | `openpyxl 3.1.5`, `python-docx 1.2.0`; no fastapi, pymupdf, litellm | Ingestion deps go in a venv, not global |

### Environment variables (names only, values not read)
Relevant names found: `FELO_API_KEY`, `HUBSPOT_PRIVATE_APP_TOKEN`, `CLAUDE_CODE_MESSAGING_TOKEN`. **No `HF_TOKEN`, no LiteLLM key, no `DATABASE_URL`.** Secrets for this project will live in a git-ignored `.env`.

## 3. Existing related work on this machine (important)

1. **LiteLLM gateway — `C:\ai_agents\ideas_lab\MarkivisAI`** (Docker Compose, stopped).
   - Image `ghcr.io/berriai/litellm:main-stable`, plus `postgres:16-alpine`, `redis:7-alpine`, `presidio-analyzer`, `open-webui`.
   - Routes six aliases (`fast`, `smart`, `premium`, `gpt-smart`, `gemini-pro`, `budget-deepseek`) to **OpenRouter**, not Hugging Face. Custom privacy guardrail (`markivis_guardrails.py`), Redis cache, message logging off.
   - **It runs only under Docker.** Reusing it as-is conflicts with the "no Docker" rule.
2. **Markivis AI Portal — `C:\Users\ankit\project-imp\markivs-ai-portal`** (git, phases 0–7 complete).
   - pnpm monorepo: NestJS 11 API, Next.js 16 + Tailwind 4 + shadcn web, Prisma 7 + `pg`, Jest/Vitest.
   - Already has: auth, users, audit, security engine (Presidio), LiteLLM gateway client with restricted virtual keys, model sync, usage/budgets, admin console, chat UI.
   - Postgres (`pgvector/pgvector:0.8.7-pg16`) and Presidio run in Docker; API/web can run natively.
   - It does **not** have projects, guidelines/versioning, RAG ingestion, Admin AI or Creative Studio.

This project overlaps heavily with (2). See decision D1 in [system-design.md](system-design.md#7-decisions-needed-before-phase-1).

## 4. Stack vs. machine

| Component | Native Windows? | RAM (dev, approx.) | Verdict |
|---|---|---|---|
| Next.js 16 dev server | Yes | 0.6–1.2 GB | OK |
| NestJS 11 | Yes | 0.2–0.4 GB | OK |
| PostgreSQL 17 + pgvector | Yes (EDB installer + source build) | 0.1–0.3 GB | OK after build |
| FastAPI ingestion (Python 3.14 venv) | Yes | 0.1–0.3 GB, more during PDF/OCR | OK; wheels for 3.14 checked at install (R4) |
| LiteLLM proxy (native) | Unverified on Python 3.14 | 0.3–0.6 GB | Deferred to Phase 5 (D3) |
| Hugging Face Inference Providers | Hosted; `https://router.huggingface.co/v1` is OpenAI-compatible for chat | none local | OK; needs `HF_TOKEN` |
| Playwright | Yes; downloads Chromium ≈ 150–300 MB | per test run | OK |
| Redis / Kafka / K8s | — | — | Not used |

Total dev footprint ≈ 1.5–2.5 GB. Feasible on 16 GB, **not** with 0.5 GB free.

## 5. pgvector on native Windows

Official route (pgvector README): install PostgreSQL, install Visual Studio C++ build support, then from the *x64 Native Tools Command Prompt* run:

```bat
set "PGROOT=C:\Program Files\PostgreSQL\17"
git clone --branch v0.8.x https://github.com/pgvector/pgvector.git
cd pgvector
nmake /F Makefile.win
nmake /F Makefile.win install
```

No official prebuilt Windows binary exists. Community prebuilt DLLs exist, but they are **not recommended** (unverified binaries loaded into the DB server). Known pitfall: `postgres.h not found` happens when PostgreSQL server headers are missing. The EDB installer ships them under `include\server`, so keep the default component selection.

Alternatives considered:

| Option | Pros | Cons | Verdict |
|---|---|---|---|
| **PG 17 (EDB) + pgvector built with VS Build Tools** | Official, matches production (Linux pgvector is identical), HNSW indexes, SQL-level project filters | ~6–7 GB Build Tools download, one-time; needs admin | **Recommended** |
| PG native, vectors as `real[]`, cosine in SQL/app | No compiler | No ANN index, slow at scale, diverges from prod | Reject |
| PGlite (WASM Postgres with pgvector) | Zero install | Single connection, not a server, not production-like | Reject for app DB |
| Reuse Docker pgvector container | Already exists | Violates "no Docker" | Reject |

Build Tools can be uninstalled after pgvector is built. Rebuild is needed only when upgrading PostgreSQL major or pgvector.

## 6. Hugging Face integration (verified from official docs)

- Chat: `https://router.huggingface.co/v1` accepts the OpenAI SDK with `HF_TOKEN` as the key, and supports streaming and tools. Provider can be pinned with a suffix, e.g. `openai/gpt-oss-120b:groq`, or `:cheapest` / `:fastest`.
- Model discovery: the router exposes an OpenAI-compatible `/v1/models` list with provider metadata. We use it to **verify** models before an admin registers them.
- Embeddings: **not confirmed** on the `/v1` OpenAI route. The HF Inference feature-extraction task is the expected path. It will be checked with a real request in Phase 6 before the embedding model is chosen. Embedding dimension is fixed per model, so this choice is pinned in a migration.
- Image generation/editing: a separate text-to-image task API, so it gets its own adapter (Phase 7).
- LiteLLM documents a `huggingface/` provider, so LiteLLM can sit in front later without app changes (both speak the OpenAI protocol).

## 7. Risks

| # | Risk | Impact | Mitigation |
|---|---|---|---|
| R1 | 0.5 GB free RAM (Chrome + VS Code ≈ 10.6 GB) | Swapping, slow builds, Playwright flakiness | Close unused Chrome tabs during dev; `next dev` with Turbopack; run Playwright only on demand |
| R2 | pgvector build fails (headers, wrong prompt, PG major mismatch) | Blocks RAG (Phase 6), not Phases 1–5 | Use x64 Native Tools prompt, EDB default headers, pin pgvector tag; vector migration isolated so Phase 1 can proceed |
| R3 | Existing LiteLLM is Docker-only + OpenRouter | "Reuse LiteLLM" and "no Docker" conflict | Decision D3; app talks OpenAI protocol so the choice changes only a base URL |
| R4 | Python 3.14 is new; some wheels (PyMuPDF, OCR libs, LiteLLM proxy deps) may lag | Ingestion install fails | Check wheels in a venv at Phase 6; fallback is Python 3.13 via the `py` launcher (needs approval) |
| R5 | No `HF_TOKEN` set | No real AI calls | You create a fine-grained token with "Make calls to Inference Providers"; it goes only in `.env` |
| R6 | Feature overlap with `markivs-ai-portal` | Duplicate effort, two diverging codebases | Decision D1 |
| R7 | EDB installer and pgvector install write to `C:\Program Files` and add a Windows service | System change | Explicit approval below; default port 5432 is free |

## 8. Proposed installation steps (awaiting approval)

| Step | What | Size | When | Reversible |
|---|---|---|---|---|
| I1 | PostgreSQL 17.x via EDB Windows installer (server + command-line tools; skip StackBuilder/pgAdmin if you like), service on port 5432 | ~0.4 GB | Phase 1 | Uninstall via Apps |
| I2 | VS 2022 Build Tools, workload "Desktop development with C++" (MSVC + Windows SDK only) | ~6–7 GB | Phase 1 (one-time) | Uninstall after I3 |
| I3 | Build and install pgvector v0.8.x into PG 17; `CREATE EXTENSION vector` in our DB only | <10 MB | Phase 1 | `DROP EXTENSION` + delete DLL |
| I4 | Project-local npm deps via pnpm (no global installs) | ~0.8–1.2 GB in `node_modules` | Phase 1 | Delete folder |
| I5 | Playwright Chromium | ~0.2 GB | Phase 1 tests | `pnpm exec playwright uninstall` |
| I6 | Python venv `apps/ingestion/.venv` (FastAPI, PyMuPDF, …) | ~0.3 GB | Phase 6 | Delete folder |
| I7 | LiteLLM — per decision D3 | 0–0.5 GB | Phase 5 | — |

No existing database, service or config is touched. The MarkivisAI LiteLLM stack and the portal stay as they are.

**Status (2026-12-03, approved and done):** I1 PostgreSQL 17.12 (service `postgresql-x64-17`, port 5432, automatic start, pgAdmin/StackBuilder skipped). I2 VS 2022 Build Tools 17.14 (MSVC x64 + Windows 11 SDK only). I3 pgvector v0.8.7 built and installed, **but blocked at load time** (see §9). I4 done. I5 not needed: Playwright uses the installed Chrome.

## 9. Finding: Windows Smart App Control blocks self-built native code

Smart App Control is **On (enforcing)** on this machine (`VerifiedAndReputablePolicyState = 1`). It refuses to load any unsigned binary without cloud reputation. Evidence: Code Integrity events 3033/3077 for `postgres.exe` loading `lib\vector.dll`; Node refusing `argon2.node` built by node-gyp ("An Application Control policy has blocked this file").

| Binary | Result | Fix applied |
|---|---|---|
| `vector.dll` (pgvector, compiled here) | **Blocked** | None yet: decision pending (below). Phases 1-5 do not need it |
| `argon2.node` compiled by node-gyp | Blocked | `allowBuilds: argon2: false`: the package's shipped, widely distributed prebuild loads fine |
| Prisma engines, Next SWC, lightningcss, Tailwind oxide (npm prebuilds) | Load fine | — |
| Installed Google Chrome (Playwright `channel: 'chrome'`) | Fine | — |

Rule for this machine: **never compile native modules locally**; prefer packages that ship prebuilt Windows binaries.

Options for pgvector (needed from Phase 6):

| Option | Effect | Trade-off |
|---|---|---|
| A. Turn Smart App Control off (Windows Security > App & browser control) | pgvector works natively, as built | System-wide security reduction. On many Windows 11 builds it **cannot be turned back on** without resetting Windows. Your decision |
| B. Keep SAC on; Windows dev stores embeddings as `real[]` and ranks them in SQL without an ANN index; servers use pgvector | No system change | Dev and prod retrieval SQL differ (hidden behind one repository interface, both covered by the same isolation tests). Fine for dev-sized corpora (thousands of chunks), slow beyond that |
| C. Run the database for RAG on the future company server (Linux + pgvector) and point dev at it | Production-identical | Needs that server earlier; dev depends on the network |

**Decided 2026-12-03: option B** (D10).

## Sources
- pgvector Windows build: [pgvector README](https://sources.debian.org/src/pgvector/0.8.1-2/README.md), [pgvector4windows notes](https://github.com/ranga-NSL/pgvector4windows), [PG17/18 header error write-up](https://medium.com/@sanogoi30/installation-de-pgvector-pour-postgresql-17-et-18-cas-dune-erreur-fichiers-introuvables-833f0f2cc4a2)
- Hugging Face: [Inference Providers](https://huggingface.co/docs/inference-providers/index), [Chat completion task](https://huggingface.co/docs/inference-providers/en/tasks/chat-completion), [Hub API / model listing](https://huggingface.co/docs/inference-providers/hub-api)
- LiteLLM: [PyPI](https://pypi.org/project/litellm/1.95.0/), [Python 3.14 install report (Arch AUR)](https://aur.archlinux.org/packages/litellm?all_reqs=1)
