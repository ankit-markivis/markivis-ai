# AWS deployment design

Status: **design only**. Nothing has been provisioned, no Dockerfiles have been built on the dev machine (the machine rules exclude Docker), and nothing here has been tested on AWS. Costs below are not quoted: check the AWS pricing calculator for the chosen region before approving anything.

## Target shape (one agency, tens of users)

```
Users ──HTTPS──> ALB (ACM certificate, WAF managed rules)
                  │
                  └─> ECS Fargate service "web"  (Next.js, port 3000)  ──/api/* proxy──>  ECS Fargate service "api" (NestJS, port 3001, private)
                                                                                         │        │
                                                                     RDS PostgreSQL 17 ──┘        └── EFS (STORAGE_DIR)  or  S3 (after the adapter exists)
                                                                     (pgvector extension)
Secrets Manager ──> task env (DATABASE_URL, provider keys, SESSION secrets)
CloudWatch Logs <── JSON log lines (requestId per request);  CloudWatch alarms ──> SNS email
```

- **Private subnets** for both services and RDS; only the ALB is public. The API is reachable only from the web service's security group, same as today's loopback-only rule.
- **One API task** until the per-process parts move out (see "Before more than one API task").
- **RDS PostgreSQL 17**, Multi-AZ for production, automated backups (7–35 days) plus point-in-time recovery. Enable `vector` (pgvector) there: it is supported on RDS, unlike the Windows dev machine.
- **Files:** S3 (set `STORAGE_BACKEND=s3`, see [Storage backends](../operations/storage.md)). The S3 adapter is built and tested against a local S3-compatible fake server, **not against real AWS S3 or LocalStack**. EFS mounted at `STORAGE_DIR` also works with `STORAGE_BACKEND=local`.
- **Secrets** in Secrets Manager, injected as task environment variables. Nothing secret in images, task definitions or logs. The browser never sees provider keys (already true: the web proxies `/api/*`).

## Code changes needed before the first deploy

These are small but real; none is done yet.

1. **Listen address.** `main.ts` listens on `127.0.0.1` and trusts only a loopback proxy. In a container it must listen on `0.0.0.0` and trust the web task's address range. Add `API_HOST` and `TRUST_PROXY` settings (defaults keep today's behaviour).
2. **Dockerfiles** for `apps/api` and `apps/web` (multi-stage: `pnpm install --frozen-lockfile`, `pnpm build:packages`, build, then a slim Node 24 runtime image running as a non-root user). Run `prisma migrate deploy` as a one-off ECS task before each release, never at container start.
3. **pgvector.** Add a migration that creates `vector` columns and an HNSW index next to today's `real[]` column, and a search path that uses `<=>`. Test it against RDS (or any Linux PostgreSQL with pgvector) before switching. See `docs/database/schema.md` (pgvector note) for the shadow-database caveat.
4. **S3 bucket setup** (the adapter itself is done): private bucket, block all public access, default encryption (SSE-S3 or SSE-KMS), versioning on, a task role limited to `s3:GetObject`, `s3:PutObject`, `s3:DeleteObject` on the bucket (or prefix) and `s3:ListBucket` for the health check. Leave `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` unset on AWS so the task role is used.
5. **Request id from the web proxy.** The API already accepts a well-formed `X-Request-Id`; have the Next.js proxy send one so web and API lines share it.

## Before more than one API task

Per-process today: the login and chat rate limiters, chat Stop, embedding backfill and the image job runner. Move rate limits to PostgreSQL (or ElastiCache) behind `RateLimiter`, and jobs to a queue (AD-5 upgrade path), before scaling out.

## Release process

1. CI: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:int` (against a throwaway `*_test` database), `pnpm test:e2e`.
2. Build and push images to ECR (immutable tags).
3. Run the migration task (`prisma migrate deploy`). Migrations are forward-only; read each generated SQL file before merging (see CLAUDE.md).
4. Update the ECS services (rolling, health check `/health/ready` for the API and `/login` for the web).
5. Roll back by redeploying the previous image tag. A migration that dropped or rewrote data needs the restore runbook instead, so such migrations need explicit sign-off.

## Monitoring

| Signal | Source | Alarm |
|---|---|---|
| API health | ALB target health on `/health/ready` | any unhealthy target for 5 min |
| 5xx rate | ALB metrics | > 2% for 10 min |
| AI failure rate | `/admin/system` (`last24h.failureRate`), or a log metric filter on `level=error` with context `Chat` / `Creative` | > 10% |
| Database | RDS CPU, free storage, connections | storage < 20%, CPU > 80% for 15 min |
| Document backlog | `/admin/system` (`documents.failed`, `chunksWithoutEmbedding`) | visible in the Usage page; alarm optional |
| Spend | Usage page (estimated) + AWS Budgets on the account | budget alert at the agreed monthly figure |

## Security checklist for the AWS account

- Root account MFA, no access keys; humans through IAM Identity Center.
- Task roles with least privilege (Secrets Manager read for the named secrets only; S3 bucket access only if S3 is used).
- RDS encrypted, not publicly accessible, TLS required (`sslmode=require` in `DATABASE_URL`).
- ALB: HTTPS only (redirect 80), TLS 1.2+, WAF managed common rules; `Secure` cookies are already on when `NODE_ENV=production`.
- CloudTrail on, logs retained per the agency's policy; CloudWatch log retention set (for example 90 days).
