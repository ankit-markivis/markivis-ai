import type { Provider } from '@nestjs/common';
import { ENV, type Env } from '../config/env';
import { DocumentStorage } from './document-storage';
import { LocalStorage } from './local-storage';
import { S3Storage } from './s3-storage';

/** Picks the storage implementation from STORAGE_BACKEND. Everything else injects `DocumentStorage`. */
export const storageProvider: Provider = {
  provide: DocumentStorage,
  inject: [ENV],
  useFactory: (env: Env): DocumentStorage =>
    env.STORAGE_BACKEND === 's3'
      ? new S3Storage({
          bucket: env.S3_BUCKET!, // required by the env schema when the backend is s3
          region: env.S3_REGION,
          prefix: env.S3_PREFIX,
          endpoint: env.S3_ENDPOINT,
          credentials: env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY ? { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY } : undefined,
        })
      : new LocalStorage(env.STORAGE_DIR),
};
