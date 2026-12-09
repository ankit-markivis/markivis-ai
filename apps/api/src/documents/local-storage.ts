import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access, constants, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { NotFoundException } from '@nestjs/common';
import { DocumentStorage, STORAGE_KEY } from './document-storage';

/** Files on local disk under `dir`, named by a random UUID. */
export class LocalStorage extends DocumentStorage {
  readonly backend = 'local' as const;
  constructor(private readonly dir: string) {
    super();
  }

  async put(buf: Buffer): Promise<string> {
    const key = randomUUID();
    await mkdir(this.dir, { recursive: true });
    await writeFile(this.path(key), buf, { flag: 'wx' });
    return key;
  }

  async read(key: string): Promise<Buffer> {
    return readFile(this.path(key)).catch(notFound);
  }

  async stream(key: string): Promise<Readable> {
    await stat(this.path(key)).catch(notFound);
    return createReadStream(this.path(key));
  }

  async remove(key: string): Promise<void> {
    await rm(this.path(key), { force: true });
  }

  check(): Promise<boolean> {
    return access(this.dir, constants.W_OK).then(
      () => true,
      () => false,
    );
  }

  private path(key: string): string {
    if (!STORAGE_KEY.test(key)) throw new Error('Invalid storage key');
    return path.join(this.dir, key);
  }
}

function notFound(e: NodeJS.ErrnoException): never {
  if (e.code === 'ENOENT') throw new NotFoundException('File not found');
  throw e;
}
