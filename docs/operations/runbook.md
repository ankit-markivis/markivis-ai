# Operations runbook

For whoever keeps the workspace running. Commands are PowerShell from the repository root.

## Health

| Check | How | Healthy |
|---|---|---|
| API alive / ready | `GET http://127.0.0.1:3001/health/live`, `/health/ready` | `200`; ready also checks the database |
| Overall | Web app → Administration → **Usage** (System health panel) | Database OK, file storage writable, AI failure rate under 10%, no failed documents |
| Providers | Usage page lists providers with credentials; **Models → Test** proves a key works | Test replies |

"Credentials present" never means "credentials valid". Use Test after changing a key.

## Logs

- `LOG_FORMAT=json` (default when `NODE_ENV=production`): one JSON object per line with `level`, `context`, `message`, `timestamp` and `requestId`. `LOG_FORMAT=pretty` gives coloured text with a short request id.
- Every HTTP response has an `X-Request-Id` header. To trace a user's problem, ask for the time and page, find the request line (`context: "http"`, method, path, status, ms), then filter by its `requestId`.
- Logs never contain prompts, answers, document text, cookies or keys. A safety net masks key-like values; if you ever see a secret in a log, rotate it and report it as a bug.

## File storage

Files (documents and images) live in `STORAGE_DIR` (default) or in an S3 bucket. See [storage.md](storage.md) for switching, the one-time copy, and testing with an emulator. The Usage page shows which backend is in use and whether it is reachable.

## Backups

```powershell
powershell -ExecutionPolicy Bypass -File scripts\backup.ps1                 # -> backups\companyai-<UTC time>\
powershell -ExecutionPolicy Bypass -File scripts\restore.ps1 -Backup backups\<folder> -Verify
```

- `backup.ps1` writes `db.dump` (pg_dump custom format), `files.zip` (everything in `STORAGE_DIR`: documents and images) and `manifest.json` (SHA-256 of both, row count of every table). It only reads the database.
- `restore.ps1 -Verify` checks both checksums, restores into a throwaway `<db>_restore_check` database, compares every table's row count with the manifest, unpacks and counts the files, then drops the throwaway database. **Run it after every backup you intend to keep**: an unverified backup is a hope, not a backup.
- Row counts are taken right after the dump, so on a busy system a count can differ slightly. Stop the API during the backup for an exact match.
- With `STORAGE_BACKEND=s3`, `backup.ps1` backs up the database only (it warns, and the manifest says `backend: s3`). Protect the bucket with versioning and replication instead.
- Copy backup folders off the machine (they contain everything, including password hashes and documents). `backups/` is git-ignored.

Verified on 2026-12-09: dev database (34 tables) restored with matching counts; file archive round trip with nested folders; restore refused the live database and a non-empty one.

## Restoring for real

Restore never overwrites. To recover:

1. Create an empty database (owner = the app role), e.g. `companyai_restored`, and an empty folder for files.
2. `scripts\restore.ps1 -Backup backups\<folder> -Target companyai_restored -Files D:\restore\files -IUnderstandThisReplacesData`
3. Stop the API, point `DATABASE_URL` and `STORAGE_DIR` in `.env` at the restored copies, run `pnpm db:migrate` (a no-op when current), start the API, sign in and spot-check.
4. Keep the old database until you are sure; then drop it by hand.

Sessions in the backup are still valid after a restore. Sign everyone out (disable and re-enable users, or clear `sessions`) if the backup is old or the incident involved account misuse.

## Common incidents

| Symptom | Likely cause | Action |
|---|---|---|
| "…not connected" / 503 on AI features | Provider key missing in `.env` | Add the key, restart the API, press Test on a model |
| "rejected the server's credentials" | Key wrong, expired or lacks scope | Replace the key; check the provider console |
| 429 "…limit is reached. It resets …" (your own limit also shows X of Y) | A usage limit | Limits page: raise or remove it, or wait for the reset |
| Image jobs stuck as "Queued" after a restart | Expected: restarts mark unfinished jobs FAILED; users press Generate again | None |
| Documents stay "Searchable (keyword)" | No embedding model, or embedding provider failing | Add an Embeddings model and Test it; System health shows passages not indexed |
| Costs show "—" | No price for that model | Models → Pricing and access → add a price (past calls stay without cost) |
| Migration fails with an index error | A Prisma-generated `DROP INDEX` for a hand-written index | See CLAUDE.md: remove the DROP line, re-run |

## Changing prices and limits

- Prices are never edited. Add a new price with an effective date; past calls keep their recorded cost.
- Limits apply from the next call. A person-specific limit replaces the default person limit for that person.
- Every change is in the Audit log (`model_price.created`, `usage_limit.created`, `usage_limit.deleted`).
