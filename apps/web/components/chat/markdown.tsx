'use client';

import { Check, Copy } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { parseMarkdown, type Block, type Inline } from '@/lib/markdown';

/** Renders model output as React elements only (no HTML injection). See lib/markdown.ts. */
export function Markdown({ text }: { text: string }) {
  return <div className="space-y-2.5">{parseMarkdown(text).map((b, i) => <BlockView key={i} b={b} />)}</div>;
}

function Inlines({ v }: { v: Inline[] }) {
  return v.map((p, i): ReactNode => {
    if (p.t === 'code') return <code key={i} className="rounded bg-surface-2 px-1 py-0.5 font-mono text-[12px]">{p.v}</code>;
    if (p.t === 'strong') return <strong key={i} className="font-semibold">{p.v}</strong>;
    if (p.t === 'em') return <em key={i}>{p.v}</em>;
    if (p.t === 'link')
      return (
        <a key={i} href={p.href} target="_blank" rel="noopener noreferrer nofollow" className="text-accent underline">
          {p.v}
        </a>
      );
    return <span key={i}>{p.v}</span>;
  });
}

function BlockView({ b }: { b: Block }) {
  switch (b.t) {
    case 'code':
      return <CodeBlock lang={b.lang} code={b.v} />;
    case 'h':
      return <p className={b.level === 1 ? 'text-base font-semibold' : 'font-semibold'}><Inlines v={b.v} /></p>;
    case 'ul':
    case 'ol': {
      const List = b.t;
      return (
        <List className={b.t === 'ul' ? 'list-disc space-y-1 pl-5' : 'list-decimal space-y-1 pl-5'}>
          {b.items.map((it, i) => (
            <li key={i}><Inlines v={it} /></li>
          ))}
        </List>
      );
    }
    case 'quote':
      return <blockquote className="whitespace-pre-wrap border-l-2 border-line pl-3 text-muted"><Inlines v={b.v} /></blockquote>;
    case 'table':
      return (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-[12px]">
            <thead>
              <tr>{b.head.map((c, i) => <th key={i} className="border-b border-line px-2 py-1 font-semibold"><Inlines v={c} /></th>)}</tr>
            </thead>
            <tbody>
              {b.rows.map((r, i) => (
                <tr key={i}>{r.map((c, j) => <td key={j} className="border-b border-line px-2 py-1 align-top"><Inlines v={c} /></td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    default:
      return <p className="whitespace-pre-wrap"><Inlines v={b.v} /></p>;
  }
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  return (
    <div className="overflow-hidden rounded-lg border border-line bg-surface-2">
      <div className="flex items-center justify-between border-b border-line px-2.5 py-1 text-[11px] text-muted">
        <span>{lang || 'code'}</span>
        <CopyButton text={code} label="Copy code" />
      </div>
      <pre className="overflow-x-auto p-2.5 font-mono text-[12px] leading-relaxed"><code>{code}</code></pre>
    </div>
  );
}

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={() => navigator.clipboard.writeText(text).then(() => (setDone(true), setTimeout(() => setDone(false), 1500)))}
      className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-muted hover:text-fg"
    >
      {done ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
      <span aria-live="polite" className="sr-only">{done ? 'Copied' : ''}</span>
    </button>
  );
}
