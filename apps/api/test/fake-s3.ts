import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A tiny S3-compatible server for tests (path-style: /bucket/key). Supports what the app uses:
 * PutObject, GetObject, DeleteObject, HeadBucket. Not AWS: it proves our client code, not AWS permissions.
 */
export class FakeS3 {
  readonly objects = new Map<string, Buffer>();
  private server!: Server;
  endpoint = '';

  constructor(readonly bucket: string) {}

  async start() {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const [bucket, ...rest] = decodeURIComponent((req.url ?? '').split('?')[0]).replace(/^\//, '').split('/');
        const key = rest.join('/');
        const error = (status: number, code: string) =>
          res.writeHead(status, { 'content-type': 'application/xml' }).end(`<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>${code}</Message></Error>`);
        if (bucket !== this.bucket) return error(404, 'NoSuchBucket');
        if (!key) return req.method === 'HEAD' ? res.writeHead(200).end() : error(405, 'MethodNotAllowed');
        if (req.method === 'PUT') {
          this.objects.set(key, Buffer.concat(chunks));
          return res.writeHead(200, { ETag: '"fake"' }).end();
        }
        if (req.method === 'GET') {
          const body = this.objects.get(key);
          return body ? res.writeHead(200, { 'content-length': body.length, 'content-type': 'application/octet-stream' }).end(body) : error(404, 'NoSuchKey');
        }
        if (req.method === 'DELETE') {
          this.objects.delete(key);
          return res.writeHead(204).end();
        }
        return error(405, 'MethodNotAllowed');
      });
    });
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    this.endpoint = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  stop() {
    return new Promise<void>((r) => this.server.close(() => r()));
  }
}
