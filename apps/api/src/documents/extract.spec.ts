import { makePdf, makeXlsx } from '../../test/fixtures';
import { chunk, detectType, extract, zipUncompressedSize } from './extract';

describe('detectType', () => {
  it('needs an allowed extension and matching content', async () => {
    expect(detectType('Brief.PDF', makePdf('x'))).toBe('pdf');
    expect(detectType('brief.pdf', Buffer.from('not a pdf'))).toBeNull();
    expect(detectType('notes.md', Buffer.from('# Notes'))).toBe('md');
    expect(detectType('notes.txt', Buffer.from([0x68, 0x00, 0x69]))).toBeNull(); // NUL byte: binary
    expect(detectType('notes.txt', Buffer.from([0xff, 0xfe, 0xfd]))).toBeNull(); // not UTF-8
    expect(detectType('book.xlsx', await makeXlsx({ A: [[1]] }))).toBe('xlsx');
    expect(detectType('book.docx', Buffer.from('plain text'))).toBeNull();
    expect(detectType('run.exe', Buffer.from('MZ'))).toBeNull();
    expect(detectType('constructor', Buffer.from('x'))).toBeNull();
  });
});

describe('extract', () => {
  it('reads PDF text page by page', async () => {
    expect(await extract('pdf', makePdf('Launch plan for Q3', 'Budget is 40k'))).toEqual([
      { location: 'page 1', text: 'Launch plan for Q3' },
      { location: 'page 2', text: 'Budget is 40k' },
    ]);
  });

  it('reads every sheet of a workbook as CSV rows', async () => {
    const buf = await makeXlsx({ Budget: [['Item', 'Cost'], ['Ads', 400]], Empty: [] });
    expect(await extract('xlsx', buf)).toEqual([{ location: 'sheet Budget', text: 'Item,Cost\nAds,400' }]);
  });

  it('tidies text and rejects files without text', async () => {
    expect(await extract('txt', Buffer.from('﻿Hello   world\r\n\r\n\r\n\r\nBye'))).toEqual([{ location: null, text: 'Hello world\n\nBye' }]);
    await expect(extract('txt', Buffer.from('   \n  '))).rejects.toThrow('No text found');
  });

  it('measures zip contents before reading them', async () => {
    const buf = await makeXlsx({ A: [['x']] });
    expect(zipUncompressedSize(buf)).toBeGreaterThan(0);
    expect(zipUncompressedSize(Buffer.from('PK\x03\x04garbage'))).toBe(Infinity);
  });
});

describe('chunk', () => {
  it('keeps short sections whole and records their location', () => {
    expect(chunk([{ location: 'page 1', text: 'One.\n\nTwo.' }])).toEqual([{ position: 0, location: 'page 1', text: 'One.\n\nTwo.' }]);
  });

  it('splits long text near the size limit with overlap, never mixing sections', () => {
    const para = (n: number) => `Paragraph ${n} ${'word '.repeat(40)}`.trim();
    const text = Array.from({ length: 12 }, (_, i) => para(i)).join('\n\n');
    const out = chunk([{ location: 'page 1', text }, { location: 'page 2', text: 'Short.' }], 600, 80);
    expect(out.length).toBeGreaterThan(3);
    expect(out.every((c) => c.text.length <= 600 + 80)).toBe(true);
    expect(out.map((c) => c.position)).toEqual(out.map((_, i) => i));
    expect(out.at(-1)).toMatchObject({ location: 'page 2', text: 'Short.' });
    expect(out.filter((c) => c.location === 'page 1').map((c) => c.text).join(' ')).toContain('Paragraph 11');
    expect(out[1].text.startsWith('Paragraph')).toBe(false); // starts with the previous chunk's tail
  });

  it('hard-cuts a single enormous line', () => {
    const out = chunk([{ location: null, text: 'x'.repeat(2500) }], 1000, 0);
    expect(out.map((c) => c.text.length)).toEqual([1000, 1000, 500]);
  });
});
