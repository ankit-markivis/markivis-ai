import { describe, expect, it } from 'vitest';
import { inline, parseMarkdown } from './markdown';

describe('parseMarkdown', () => {
  it('parses the common shapes of a chat answer', () => {
    const md = ['## Plan', '', 'Two **steps** and `code`:', '', '1. First', '2. Second', '', '- a', '- b', '', '> note', '', '| Name | Cost |', '|---|---:|', '| A | 1 |', '| B | 2 |', '', '```ts', 'const x = 1;', '```'].join('\n');
    expect(parseMarkdown(md).map((b) => b.t)).toEqual(['h', 'p', 'ol', 'ul', 'quote', 'table', 'code']);
    const table = parseMarkdown(md).find((b) => b.t === 'table');
    expect(table).toMatchObject({ head: [[{ v: 'Name' }], [{ v: 'Cost' }]], rows: [[[{ v: 'A' }], [{ v: '1' }]], [[{ v: 'B' }], [{ v: '2' }]]] });
    expect(parseMarkdown(md).at(-1)).toEqual({ t: 'code', lang: 'ts', v: 'const x = 1;' });
  });

  it('keeps an unclosed fence (still streaming) as code', () => {
    expect(parseMarkdown('Here:\n```py\nprint(1)')).toEqual([
      { t: 'p', v: [{ t: 'text', v: 'Here:' }] },
      { t: 'code', lang: 'py', v: 'print(1)' },
    ]);
  });

  it('keeps line breaks inside a paragraph and citation markers as text', () => {
    expect(parseMarkdown('Budget is 40k [1].\nDate: 12 March [2].')).toEqual([{ t: 'p', v: [{ t: 'text', v: 'Budget is 40k [1].\nDate: 12 March [2].' }] }]);
  });
});

describe('inline', () => {
  it('only http(s) and mailto links become links', () => {
    expect(inline('[docs](https://example.com)')).toEqual([{ t: 'link', v: 'docs', href: 'https://example.com' }]);
    expect(inline('[x](javascript:alert(1))')[0]).toMatchObject({ t: 'text' });
    expect(inline('[x](data:text/html,hi)')[0]).toMatchObject({ t: 'text' });
  });

  it('treats HTML as text', () => {
    expect(inline('<img src=x onerror=alert(1)>')).toEqual([{ t: 'text', v: '<img src=x onerror=alert(1)>' }]);
  });

  it('does not italicise snake_case or arithmetic', () => {
    expect(inline('use file_name_here and 2 * 3 * 4').every((p) => p.t === 'text')).toBe(true);
  });
});
