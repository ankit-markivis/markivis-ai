# Testing

| Suite | Command | What it covers | Count (2026-12-09) |
|---|---|---|---|
| API unit (Jest) | `pnpm --filter @companyai/api test` | Pure logic: guideline engine, chat prompt, providers against a local fake HTTP server, image sniffing, review parsing, logger redaction | 71 |
| API integration (Jest, real PostgreSQL) | `pnpm test:int` | Every HTTP route through the real Nest app and the `companyai_test` database, with a scripted model gateway | 136 |
| Web unit (Vitest) | `pnpm --filter @companyai/web test` | Navigation by permission, API client, Markdown parser (including injection cases) | 11 |
| End-to-end (Playwright, installed Chrome) | `pnpm test:e2e` | The real web app and API (built) on ports 3100/3101 against `companyai_test`, with a local fake model server | 20 |

`pnpm test` runs both unit suites. Lint and types: `pnpm lint`, `pnpm typecheck`.

## Rules

- Integration and E2E use only `DATABASE_URL_TEST`; helpers refuse any database whose name does not end in `_test`.
- Tests never call a real AI provider. The API tests inject `ScriptedGateway` (`apps/api/test/helpers.ts`); E2E points every provider URL (chat, embeddings, images) at `apps/web/e2e/fake-model.mjs`, which returns deterministic text, tool calls and real PNG bytes.
- A mocked assertion never replaces a behaviour test: access rules are tested through HTTP with real sessions and real rows, for example the cross-project leakage suite in `test/documents.int-spec.ts`.
- New retrieval paths get cases in `test/documents.int-spec.ts`.

## Security-relevant suites

| Area | Where |
|---|---|
| Tenant and project isolation (documents, chat, agents, creative assets, usage) | `documents.int-spec.ts`, `chat.int-spec.ts`, `agents.int-spec.ts`, `creative.int-spec.ts`, `usage.int-spec.ts` |
| Shared agents run with the runner's rights | `agents.int-spec.ts`, `chat.int-spec.ts` (agents), `creative.int-spec.ts` (image proposals) |
| Secrets never reach the browser | `chat.int-spec.ts` (secrets), `e2e/chat.spec.ts` (all response bodies) |
| Prompt injection from documents stays fenced | `chat-prompt.spec.ts`, `documents.int-spec.ts` |
| Invented citations are dropped | `documents.int-spec.ts` |
| Markdown cannot inject markup | `lib/markdown.test.ts`, `e2e/chat.spec.ts` |
| Limits enforced in the API | `usage.int-spec.ts`, `e2e/studio.spec.ts` |
| Append-only audit and usage tables | `app.int-spec.ts`, `usage.int-spec.ts` |
| File storage contract: local and S3 behave the same; keys cannot be path tricks; whole API on S3 | `storage.int-spec.ts` (fake S3 server) |
| LIKE wildcards are literal | `chat.int-spec.ts` (search), `usage.int-spec.ts` (audit filter) |

## Not covered by automated tests

- Real provider calls (Hugging Face, OpenAI, Anthropic, Gemini): no credentials on the dev machine. The adapters are tested against a local fake HTTP server that speaks each API's format; live behaviour is unverified.
- Real AWS S3 and LocalStack: the S3 code is tested against a fake S3 server only (`test/fake-s3.ts`).
- pgvector search (blocked on this machine; see the AWS design).
- Backup and restore are verified by `scripts\restore.ps1 -Verify`, run by hand (see the runbook), not in CI.
- Load and soak testing.
