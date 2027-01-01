'use client';

import { useRef, useState } from 'react';
import { cn } from '@/components/ui/cn';
import type { Person } from '@/lib/tasks';
import { areaClass } from './TaskFields';

/** A message box that offers people after "@": pick with the mouse or the arrow keys and Enter. Enter sends, Shift+Enter starts a new line. */
export function MessageBox({ value, onChange, people, label = 'Write a message', autoFocus, onFiles, onEscape }: {
  value: string; onChange: (v: string) => void; people: Person[]; label?: string; autoFocus?: boolean; onFiles?: (f: File[]) => void; onEscape?: () => void;
}) {
  const box = useRef<HTMLTextAreaElement>(null);
  const [word, setWord] = useState<string | null>(null);
  const [at, setAt] = useState(0);
  const found = word === null ? [] : people.filter((p) => p.name.toLowerCase().includes(word) || p.email.toLowerCase().startsWith(word)).slice(0, 6);
  const look = (el: HTMLTextAreaElement) => {
    const m = /(?:^|\s)@([\p{L}\p{N}._-]*)$/u.exec(el.value.slice(0, el.selectionStart));
    setWord(m ? m[1].toLowerCase() : null);
    setAt(0);
  };
  const pick = (p: Person) => {
    const el = box.current;
    if (!el) return;
    const before = el.value.slice(0, el.selectionStart).replace(/@[\p{L}\p{N}._-]*$/u, `@${p.email.split('@')[0]} `);
    onChange(before + el.value.slice(el.selectionStart));
    setWord(null);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(before.length, before.length); });
  };
  return (
    <div className="relative min-w-0 flex-1">
      <textarea
        ref={box} autoFocus={autoFocus} aria-label={label} placeholder="Write a message. Type @ to mention someone." maxLength={10000} rows={2} className={cn(areaClass, 'max-h-40 min-h-0')} value={value}
        onChange={(e) => { onChange(e.target.value); look(e.target); }}
        onBlur={() => setWord(null)}
        onPaste={(e) => { const f = [...e.clipboardData.files]; if (f.length && onFiles) { e.preventDefault(); onFiles(f); } }}
        onKeyDown={(e) => {
          if (found.length) {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); return setAt((at + (e.key === 'ArrowDown' ? 1 : found.length - 1)) % found.length); }
            if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); return pick(found[at]); }
            if (e.key === 'Escape') return setWord(null);
          }
          // Enter also ends a word in an input method, for example for Hindi: that is not sending.
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); }
          else if (e.key === 'Escape') onEscape?.();
        }}
      />
      {found.length > 0 && (
        <ul role="listbox" aria-label="People to mention" className="absolute bottom-full left-0 z-10 mb-1 w-64 rounded-md border border-line bg-surface p-1 shadow-md">
          {found.map((p, i) => <li key={p.id} role="option" aria-selected={i === at} className={cn('cursor-pointer rounded px-2 py-1 text-base', i === at && 'bg-surface-subtle')} onMouseDown={(e) => { e.preventDefault(); pick(p); }}>{p.name} <span className="text-sm text-ink-500">@{p.email.split('@')[0]}</span></li>)}
        </ul>
      )}
    </div>
  );
}
