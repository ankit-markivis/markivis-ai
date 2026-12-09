import type { Readable } from 'node:stream';

/** Storage keys are random UUIDs made by the server, never derived from a user's file name. */
export const STORAGE_KEY = /^[0-9a-f-]{36}$/;

/**
 * Where uploaded files and generated images live. Every file access in the app goes through this class;
 * the implementation is chosen by STORAGE_BACKEND (see storage.provider.ts): local disk or S3.
 */
export abstract class DocumentStorage {
  abstract readonly backend: 'local' | 's3';
  /** Saves the bytes under a new random key and returns it. */
  abstract put(buf: Buffer): Promise<string>;
  /** The whole file. Throws NotFoundException when it does not exist. */
  abstract read(key: string): Promise<Buffer>;
  /** The file as a stream, for downloads. Throws NotFoundException when it does not exist. */
  abstract stream(key: string): Promise<Readable>;
  /** Deletes the file; missing files are not an error. */
  abstract remove(key: string): Promise<void>;
  /** Whether the storage can be written to right now (for the system health page). */
  abstract check(): Promise<boolean>;
}
