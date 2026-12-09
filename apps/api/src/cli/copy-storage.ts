import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { loadEnv } from '../config/env';
import { STORAGE_KEY } from '../documents/document-storage';

/**
 * Copies the files in STORAGE_DIR into the S3 bucket from the S3_* settings, keeping each file's key.
 * Run once after switching STORAGE_BACKEND from local to s3; safe to run again (same key, same content).
 * Copies only: the local files are left in place, so you can check and roll back. Use --dry-run to list without uploading.
 */
async function main() {
  const env = loadEnv();
  if (!env.S3_BUCKET) throw new Error('Set S3_BUCKET (and the other S3_* settings) first');
  const dry = process.argv.includes('--dry-run');
  const client = new S3Client({
    region: env.S3_REGION,
    endpoint: env.S3_ENDPOINT,
    forcePathStyle: !!env.S3_ENDPOINT,
    credentials: env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY ? { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY } : undefined,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  const names = (await readdir(env.STORAGE_DIR).catch(() => [])).filter((n) => STORAGE_KEY.test(n));
  let copied = 0;
  for (const name of names) {
    if (!dry) await client.send(new PutObjectCommand({ Bucket: env.S3_BUCKET, Key: env.S3_PREFIX ? `${env.S3_PREFIX}/${name}` : name, Body: await readFile(path.join(env.STORAGE_DIR, name)), ContentType: 'application/octet-stream' }));
    copied++;
  }
  console.log(`${dry ? 'Would copy' : 'Copied'} ${copied} file(s) from ${env.STORAGE_DIR} to bucket ${env.S3_BUCKET}${env.S3_PREFIX ? `/${env.S3_PREFIX}` : ''}.`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
