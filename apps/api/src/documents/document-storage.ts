import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import { ENV, type Env } from '../config/env';

const KEY = /^[0-9a-f-]{36}$/;

/**
 * Files on local disk under STORAGE_DIR, named by a random UUID (never by the user's file name).
 * shortcut: local disk only; add an S3/MinIO class with the same methods when the API runs on more than one machine.
 */
@Injectable()
export class DocumentStorage {
  constructor(@Inject(ENV) private readonly env: Env) {}

  async put(buf: Buffer): Promise<string> {
    const key = randomUUID();
    await mkdir(this.env.STORAGE_DIR, { recursive: true });
    await writeFile(this.path(key), buf, { flag: 'wx' });
    return key;
  }

  path(key: string): string {
    if (!KEY.test(key)) throw new Error('Invalid storage key');
    return path.join(this.env.STORAGE_DIR, key);
  }

  remove(key: string): Promise<void> {
    return rm(this.path(key), { force: true });
  }
}
