import { isUtf8 } from 'node:buffer';
import { Worker } from 'node:worker_threads';
import { DOCUMENT_TYPES, type DocumentExtension } from '@companyai/shared';

/** A part of a file with its place in it ("page 3", "sheet Budget"), for citations. */
export interface Section {
  location: string | null;
  text: string;
}
export interface Chunk extends Section {
  position: number;
}

// PDFs are parsed in a worker thread: parsing does not block the API, a runaway file is killed, and the worker can
// import() unpdf (ES-module only), which this CommonJS build and its test runner cannot.
const PDF_WORKER = `
const { parentPort, workerData } = require('node:worker_threads');
const { pathToFileURL } = require('node:url');
import(pathToFileURL(workerData.entry).href)
  .then(({ extractText }) => extractText(workerData.data, { mergePages: false }))
  .then((r) => parentPort.postMessage({ pages: r.text }), (e) => parentPort.postMessage({ error: String((e && e.message) || e) }));
`;
const PDF_TIMEOUT_MS = 60_000;

function pdfPages(buf: Buffer): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(PDF_WORKER, {
      eval: true,
      workerData: { entry: require.resolve('unpdf'), data: new Uint8Array(buf) },
      resourceLimits: { maxOldGenerationSizeMb: 512 },
    });
    const timer = setTimeout(() => void worker.terminate().then(() => reject(new Error('The PDF took too long to read'))), PDF_TIMEOUT_MS);
    worker.once('message', (m: { pages?: string[]; error?: string }) => {
      clearTimeout(timer);
      void worker.terminate();
      if (m.pages) resolve(m.pages);
      else reject(new Error('The PDF could not be read. It may be damaged or password-protected.'));
    });
    worker.once('error', () => {
      clearTimeout(timer);
      reject(new Error('The PDF could not be read. It may be damaged or too large.'));
    });
  });
}

export const MAX_TEXT_CHARS = 2_000_000;
const MAX_UNZIPPED_BYTES = 200 * 1024 * 1024;
const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

/** The file's type from its extension, confirmed by its content. Null = not accepted. */
export function detectType(fileName: string, buf: Buffer): DocumentExtension | null {
  const ext = fileName.toLowerCase().split('.').pop() ?? '';
  if (!Object.hasOwn(DOCUMENT_TYPES, ext)) return null;
  const type = ext as DocumentExtension;
  if (type === 'pdf') return buf.subarray(0, 5).toString('latin1') === '%PDF-' ? type : null;
  if (type === 'docx' || type === 'xlsx') return buf.subarray(0, 4).equals(ZIP) ? type : null;
  return isUtf8(buf) && !buf.includes(0) ? type : null;
}

/**
 * Sum of uncompressed sizes from a zip's central directory, so a small upload cannot expand into gigabytes.
 * Returns Infinity for anything it cannot read (including ZIP64), which the caller rejects.
 */
export function zipUncompressedSize(buf: Buffer): number {
  const min = Math.max(0, buf.length - 22 - 0xffff);
  let eocd = -1;
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return Infinity;
  const count = buf.readUInt16LE(eocd + 10);
  let at = buf.readUInt32LE(eocd + 16);
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (at + 46 > buf.length || buf.readUInt32LE(at) !== 0x02014b50) return Infinity;
    const size = buf.readUInt32LE(at + 24);
    if (size === 0xffffffff) return Infinity;
    total += size;
    at += 46 + buf.readUInt16LE(at + 28) + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  }
  return total;
}

/** Plain text of the file, by section. Throws an Error with a user-facing message when the file cannot be read. */
export async function extract(type: DocumentExtension, buf: Buffer): Promise<Section[]> {
  if ((type === 'docx' || type === 'xlsx') && zipUncompressedSize(buf) > MAX_UNZIPPED_BYTES) {
    throw new Error('The file expands to more than 200 MB and was not read');
  }
  let sections: Section[];
  if (type === 'pdf') {
    sections = (await pdfPages(buf)).map((t, i) => ({ location: `page ${i + 1}`, text: t }));
  } else if (type === 'docx') {
    const mammoth = await import('mammoth');
    sections = [{ location: null, text: (await mammoth.extractRawText({ buffer: buf })).value }];
  } else if (type === 'xlsx') {
    const XLSX = await import('xlsx');
    const wb = XLSX.read(buf, { type: 'buffer', dense: true, cellFormula: false, cellHTML: false });
    sections = wb.SheetNames.map((name) => ({ location: `sheet ${name}`, text: XLSX.utils.sheet_to_csv(wb.Sheets[name], { blankrows: false }) }));
  } else {
    sections = [{ location: null, text: buf.toString('utf8').replace(/^﻿/, '') }];
  }
  sections = sections.map((s) => ({ ...s, text: tidy(s.text) })).filter((s) => s.text);
  const chars = sections.reduce((n, s) => n + s.text.length, 0);
  if (!chars) throw new Error(type === 'pdf' ? 'No text found. Scanned PDFs (images of pages) are not supported yet.' : 'No text found in the file');
  if (chars > MAX_TEXT_CHARS) throw new Error('The file has more than 2 million characters of text. Split it into smaller files.');
  return sections;
}

const tidy = (t: string) =>
  t
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

/** Splits sections into pieces of about `size` characters on paragraph, then sentence, boundaries, with a small overlap. */
export function chunk(sections: Section[], size = 1200, overlap = 150): Chunk[] {
  const out: Chunk[] = [];
  for (const s of sections) {
    const parts = s.text.split(/\n{2,}/).flatMap((p) => (p.length <= size ? [p] : splitLong(p, size)));
    let cur = ''; // text of the next chunk: the previous chunk's tail (overlap) plus new parts
    let fresh = false; // whether cur holds anything not yet in a chunk
    const flush = () => {
      if (fresh && cur.trim()) out.push({ position: out.length, location: s.location, text: cur.trim() });
      cur = overlap > 0 && cur.length > overlap ? cur.slice(-overlap).replace(/^\S*\s/, '') : '';
      fresh = false;
    };
    for (const p of parts) {
      if (cur.length + p.length + 2 > size) {
        if (fresh) flush();
        if (cur.length + p.length + 2 > size) cur = ''; // no room for the overlap next to this part
      }
      cur = cur ? `${cur}\n\n${p}` : p;
      fresh = true;
    }
    flush();
  }
  return out;
}

function splitLong(p: string, size: number): string[] {
  const sentences = p.match(/[^.!?\n]+[.!?]*\s*/g) ?? [p];
  const out: string[] = [];
  let cur = '';
  for (const s of sentences) {
    if (cur && cur.length + s.length > size) {
      out.push(cur.trim());
      cur = '';
    }
    if (s.length > size) {
      // A single "sentence" longer than the limit (e.g. a table row dump): hard cut.
      for (let i = 0; i < s.length; i += size) out.push(s.slice(i, i + size));
      continue;
    }
    cur += s;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
