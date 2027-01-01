'use client';

import { Fragment, type ReactNode, type RefObject } from 'react';
import { Bold, Italic, Link2, Strikethrough, Underline } from 'lucide-react';

/** One line with simple marks (25865167): **bold**, _italic_, __underlined__, ~~struck~~ and [text](https://…). Anything else stays as it was typed. */
const MARK = /\*\*(.+?)\*\*|__(.+?)__|~~(.+?)~~|(?<![\p{L}\p{N}])_(.+?)_(?![\p{L}\p{N}])|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/u;
export function RichLine({ text }: { text: string }): ReactNode {
  const m = MARK.exec(text);
  if (!m) return text;
  const [all, b, u, s, i, label, href] = m;
  return (
    <Fragment>
      {text.slice(0, m.index)}
      {b ? <strong><RichLine text={b} /></strong> : u ? <u><RichLine text={u} /></u> : s ? <s><RichLine text={s} /></s> : i ? <em><RichLine text={i} /></em> : <a href={href} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">{label}</a>}
      <RichLine text={text.slice(m.index + all.length)} />
    </Fragment>
  );
}
/** The same line without its marks, for labels read aloud. */
export function plainLine(text: string): string {
  const m = MARK.exec(text);
  return m ? `${text.slice(0, m.index)}${plainLine(m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5])}${plainLine(text.slice(m.index + m[0].length))}` : text;
}

const MARKS = [['**', 'Bold', Bold], ['_', 'Italic', Italic], ['__', 'Underline', Underline], ['~~', 'Strikethrough', Strikethrough]] as const;
/** Puts marks around what is selected in a text field. */
export function FormatBar({ field, onChange }: { field: RefObject<HTMLInputElement | null>; onChange: (v: string) => void }) {
  const wrap = (before: string, after: string) => {
    const el = field.current;
    if (!el) return;
    const [from, to] = [el.selectionStart ?? el.value.length, el.selectionEnd ?? el.value.length];
    const inner = el.value.slice(from, to) || 'text';
    onChange(`${el.value.slice(0, from)}${before}${inner}${after}${el.value.slice(to)}`);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(from + before.length, from + before.length + inner.length); });
  };
  const button = 'inline-flex h-7 w-7 items-center justify-center rounded text-ink-500 hover:bg-surface-muted hover:text-ink';
  return (
    <span role="group" aria-label="Format the text" className="inline-flex">
      {MARKS.map(([m, label, Icon]) => <button key={label} type="button" aria-label={label} title={label} className={button} onMouseDown={(e) => e.preventDefault()} onClick={() => wrap(m, m)}><Icon size={14} aria-hidden /></button>)}
      <button
        type="button" aria-label="Link" title="Link: select the text, then give the address" className={button} onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          const url = window.prompt('Address of the link', 'https://');
          if (url && /^https?:\/\/[^\s)]+$/.test(url)) wrap('[', `](${url})`);
        }}
      ><Link2 size={14} aria-hidden /></button>
    </span>
  );
}
