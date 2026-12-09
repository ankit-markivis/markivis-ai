import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { DeleteObjectCommand, GetObjectCommand, HeadBucketCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { NotFoundException } from '@nestjs/common';
import { DocumentStorage, STORAGE_KEY } from './document-storage';

export interface S3StorageOptions {
  bucket: string;
  region: string;
  prefix?: string;
  /** Emulators and compatible servers only (LocalStack, MinIO). Unset for real AWS. */
  endpoint?: string;
  /** Unset on AWS: the SDK then uses the task or instance role. */
  credentials?: { accessKeyId: string; secretAccessKey: string };
}

/**
 * Files in an S3 bucket (AWS, or any S3-compatible server). The object name is `<prefix>/<uuid>`.
 * The bucket must be private; the API streams files to signed-in users and never hands out bucket URLs.
 */
export class S3Storage extends DocumentStorage {
  readonly backend = 's3' as const;
  private readonly client: S3Client;

  constructor(private readonly o: S3StorageOptions, client?: S3Client) {
    super();
    this.client =
      client ??
      new S3Client({
        region: o.region,
        endpoint: o.endpoint,
        forcePathStyle: !!o.endpoint, // emulators serve buckets as /bucket/key, not bucket.host
        credentials: o.credentials,
        // Send checksums only where S3 requires them: some compatible servers reject the newer default trailers.
        requestChecksumCalculation: 'WHEN_REQUIRED',
        responseChecksumValidation: 'WHEN_REQUIRED',
        maxAttempts: 3,
      });
  }

  async put(buf: Buffer): Promise<string> {
    const key = randomUUID();
    await this.client.send(new PutObjectCommand({ Bucket: this.o.bucket, Key: this.object(key), Body: buf, ContentType: 'application/octet-stream' }));
    return key;
  }

  async read(key: string): Promise<Buffer> {
    const res = await this.get(key);
    return Buffer.from(await res.Body!.transformToByteArray());
  }

  async stream(key: string): Promise<Readable> {
    return (await this.get(key)).Body as Readable;
  }

  async remove(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.o.bucket, Key: this.object(key) })); // S3 does not fail on a missing key
  }

  check(): Promise<boolean> {
    return this.client.send(new HeadBucketCommand({ Bucket: this.o.bucket })).then(
      () => true,
      () => false,
    );
  }

  private async get(key: string) {
    try {
      return await this.client.send(new GetObjectCommand({ Bucket: this.o.bucket, Key: this.object(key) }));
    } catch (e) {
      if ((e as { name?: string }).name === 'NoSuchKey') throw new NotFoundException('File not found');
      throw e;
    }
  }

  private object(key: string): string {
    if (!STORAGE_KEY.test(key)) throw new Error('Invalid storage key');
    return this.o.prefix ? `${this.o.prefix}/${key}` : key;
  }
}
