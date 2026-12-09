/**
 * A small Markdown subset for chat answers: fenced code, headings, lists, quotes, tables, paragraphs,
 * and inline code, bold, italic and links. It returns data, never HTML: the renderer builds React
 * elements, so model output cannot inject markup or script.
 */
export type Inline = { t: 'text' | 'code' | 'strong' | 'em'; v: string } | { t: 'link'; v: string; href: string };
export type Block =
  | { t: 'code'; lang: string; v: string }
  | { t: 'h'; level: 1 | 2 | 3; v: Inline[] }
  | { t: 'ul' | 'ol'; items: Inline[][] }
  | { t: 'quote'; v: Inline[] }
  | { t: 'table'; head: Inline[][]; rows: Inline[][][] }
  | { t: 'p'; v: Inline[] };

const SAFE_URL = /^(https?:\/\/|mailto:)/i;
const cells = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => inline(c.trim()));
const isTableSep = (line: string | undefined) => !!line && /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line);

export function inline(text: string): Inline[] {
  const out: Inline[] = [];
  // Underscore emphasis only at word edges, so snake_case stays text.
  const re = /`([^`]+)`|\*\*([^*]+)\*\*|(?<!\w)__([^_]+)__(?!\w)|\*([^*\s][^*]*)\*|(?<!\w)_([^_\s][^_]*)_(?!\w)|\[([^\]]+)\]\(([^)\s]+)\)/g;
  let last = 0;
  for (let m: RegExpExecArray | null; (m = re.exec(text)); ) {
    if (m.index > last) out.push({ t: 'text', v: text.slice(last, m.index) });
    if (m[1] !== undefined) out.push({ t: 'code', v: m[1] });
    else if (m[2] ?? m[3]) out.push({ t: 'strong', v: (m[2] ?? m[3])! });
    else if (m[4] ?? m[5]) out.push({ t: 'em', v: (m[4] ?? m[5])! });
    else if (SAFE_URL.test(m[7])) out.push({ t: 'link', v: m[6], href: m[7] });
    else out.push({ t: 'text', v: m[0] }); // javascript:, data: and relative links stay plain text
    last = re.lastIndex;
  }
  if (last < text.length) out.push({ t: 'text', v: text.slice(last) });
  return out;
}

export function parseMarkdown(src: string): Block[] {
  const lines = src.replace(/\r\n/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fence = /^\s*```\s*([\w+-]*)/.exec(line);
    if (fence) {
      const body: string[] = [];
      for (i++; i < lines.length && !/^\s*```\s*$/.test(lines[i]); i++) body.push(lines[i]);
      i++; // closing fence (absent while an answer is still streaming)
      blocks.push({ t: 'code', lang: fence[1], v: body.join('\n') });
      continue;
    }
    if (!line.trim()) {
      i++;
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      blocks.push({ t: 'h', level: Math.min(h[1].length, 3) as 1 | 2 | 3, v: inline(h[2]) });
      i++;
      continue;
    }
    if (line.includes('|') && isTableSep(lines[i + 1])) {
      const head = cells(line);
      const rows: Inline[][][] = [];
      for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++) rows.push(cells(lines[i]));
      blocks.push({ t: 'table', head, rows });
      continue;
    }
    const list = /^\s*([-*+]|\d+[.)])\s+/.exec(line);
    if (list) {
      const ordered = /\d/.test(list[1]);
      const items: Inline[][] = [];
      for (let m; i < lines.length && (m = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i])) && /\d/.test(m[1]) === ordered; i++) items.push(inline(m[2]));
      blocks.push({ t: ordered ? 'ol' : 'ul', items });
      continue;
    }
    if (/^\s*>/.test(line)) {
      const body: string[] = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) body.push(lines[i].replace(/^\s*>\s?/, ''));
      blocks.push({ t: 'quote', v: inline(body.join('\n')) });
      continue;
    }
    const para: string[] = [];
    for (; i < lines.length && lines[i].trim() && !/^\s*(```|#{1,6}\s|>|[-*+]\s|\d+[.)]\s)/.test(lines[i]) && !(lines[i].includes('|') && isTableSep(lines[i + 1])); i++) para.push(lines[i]);
    blocks.push({ t: 'p', v: inline(para.join('\n')) });
  }
  return blocks;
}
