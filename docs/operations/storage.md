# Storage backends: local disk or S3

Chats, messages, document text, metadata, usage and audit always live in PostgreSQL. Only **files** (uploaded documents and Studio images) use the storage backend, chosen in `.env`:

| `STORAGE_BACKEND` | Files go to | Use for |
|---|---|---|
| `local` (default) | `STORAGE_DIR` on this machine | Development, a single server |
| `s3` | An S3 bucket: real AWS, or an S3-compatible emulator (LocalStack, MinIO) | AWS, or testing the AWS setup |

Both behave the same to the rest of the app: the same file keys (random UUIDs), the same project access checks, the same downloads. The Usage page → System health shows which backend is active and whether it is reachable.

## Settings

```
STORAGE_BACKEND=s3
S3_BUCKET=markai-files
S3_REGION=eu-west-1
S3_PREFIX=prod                 # optional folder inside the bucket
S3_ENDPOINT=                   # emulators only (e.g. http://localhost:4566); leave empty for real AWS
S3_ACCESS_KEY_ID=              # emulators only; on AWS leave empty and use the task/instance role
S3_SECRET_ACCESS_KEY=
```

Starting the API with `STORAGE_BACKEND=s3` and no `S3_BUCKET` fails at boot with a message naming the variable. The two keys must be set together or not at all. With `S3_ENDPOINT` set, bucket names are sent in the path (`/bucket/key`), which emulators expect.

## Switching from local to S3 (existing files)

Keys are the same in both backends, so existing files only need to be copied:

1. Create the bucket (private, public access blocked) and fill in the `S3_*` settings, **keeping `STORAGE_BACKEND=local` for now**.
2. `pnpm --filter @companyai/api storage:copy -- --dry-run` lists what would be copied; run it without `--dry-run` to copy. It never deletes or changes local files and is safe to repeat.
3. Set `STORAGE_BACKEND=s3`, restart the API, open a document and an image to check, and look at System health.
4. Keep the local folder until you are sure, then remove it by hand.

Going back to `local` works the same way in reverse (copy the objects into `STORAGE_DIR`, named by their key); there is no command for it yet.

## Testing with an emulator (LocalStack or MinIO)

Needs Docker or another way to run the emulator, which this laptop does not allow (see CLAUDE.md). On a machine that has it, point the settings at the emulator (`S3_ENDPOINT=http://localhost:4566`, any keys, bucket created beforehand). LocalStack now requires an account and token (free non-commercial plan; check the terms for agency use); MinIO needs none.

**Status:** the S3 code is tested against a small fake S3 server in the test suite (`apps/api/test/fake-s3.ts`): put, get, delete, missing files, prefixes, health check, and the whole document and image flows through the API. It has **not** been run against LocalStack, MinIO or real AWS S3. Do that once before relying on it.

## Backups

With `local`, `scripts\backup.ps1` includes the files. With `s3` it backs up only the database and says so; protect the bucket with versioning and cross-region or cross-account replication instead.
