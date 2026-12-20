'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '@/components/ui/cn';
import { parseRupees } from '@/lib/deals';
import type { CustomField } from '@/lib/custom-fields';

export type InlineKind = 'text' | 'email' | 'tel' | 'number' | 'money' | 'date' | 'select';

/**
 * One cell of a list that can be changed where it stands (CRM-34 inline edit), as in Bitrix24's lists. Click the pencil (or press
 * Enter on it), change the value, then Enter or leave the field to save, Escape to cancel. One save at a time; if the server refuses
 * (a rule, a required field, a role that only reads this record), the value goes back and the reason shows under the cell.
 * Cells the person may not change show the value only. Clicks inside never open the row.
 *
 * `raw` is the stored value: text as is, money in paise, a date as YYYY-MM-DD, a choice by its value. `onSave` gets the new stored
 * value (null when cleared) and throws with a message when the save fails.
 */
export function InlineCell({
  display,
  raw,
  kind = 'text',
  options,
  canEdit,
  label,
  onSave,
  className,
}: {
  display: ReactNode;
  raw: string | number | null | undefined;
  kind?: InlineKind;
  options?: { value: string; label: string }[];
  canEdit: boolean;
  label: string;
  onSave: (value: string | number | null) => Promise<void>;
  className?: string;
}) {
  const start = () => (raw === null || raw === undefined ? '' : kind === 'money' ? String(Number(raw) / 100) : String(raw));
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(start);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement & HTMLSelectElement>(null);
  const busy = useRef(false);

  useEffect(() => {
    if (editing) input.current?.focus();
  }, [editing]);

  if (!canEdit) return <span className={className}>{display}</span>;

  const finish = async () => {
    if (busy.current) return;
    const before = start();
    if (text.trim() === before.trim()) {
      setEditing(false);
      return;
    }
    let value: string | number | null = text.trim() === '' ? null : text.trim();
    if (value !== null && kind === 'money') {
      const paise = parseRupees(String(value));
      if (paise === null) return setError('Enter an amount like 1,67,880');
      value = paise;
    }
    if (value !== null && kind === 'number') {
      const n = Number(String(value).replace(/,/g, ''));
      if (!Number.isFinite(n)) return setError('Enter a number');
      value = n;
    }
    busy.current = true;
    setSaving(true);
    try {
      await onSave(value);
      setError('');
      setEditing(false);
    } catch (err) {
      setText(before);
      setError(err instanceof Error ? err.message : 'Could not save');
      setEditing(false);
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };

  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  const keys = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      void finish();
    } else if (e.key === 'Escape') {
      setText(start());
      setError('');
      setEditing(false);
    }
  };

  return (
    <span className={cn('group inline-flex min-w-0 flex-col', className)} onClick={stop} onDoubleClick={stop}>
      {editing ? (
        kind === 'select' ? (
          <select
            ref={input}
            aria-label={label}
            className="h-8 rounded-md border border-line bg-surface px-2 text-sm"
            value={text}
            disabled={saving}
            onChange={(e) => setText(e.target.value)}
            onBlur={() => void finish()}
            onKeyDown={keys}
          >
            <option value="">—</option>
            {options?.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        ) : (
          <input
            ref={input}
            aria-label={label}
            type={kind === 'date' ? 'date' : kind === 'email' ? 'email' : kind === 'tel' ? 'tel' : 'text'}
            inputMode={kind === 'money' || kind === 'number' ? 'decimal' : undefined}
            className="h-8 w-full min-w-24 rounded-md border border-line bg-surface px-2 text-sm"
            value={text}
            disabled={saving}
            onChange={(e) => setText(e.target.value)}
            onBlur={() => void finish()}
            onKeyDown={keys}
          />
        )
      ) : (
        <span className="inline-flex items-center gap-1">
          <span className="min-w-0 truncate">{display}</span>
          <button
            type="button"
            aria-label={`Change ${label.toLowerCase()}`}
            className="rounded-sm px-1 text-xs text-ink-500 opacity-0 hover:bg-surface-subtle hover:text-ink focus-visible:opacity-100 group-hover:opacity-100"
            onClick={(e) => {
              e.stopPropagation();
              setText(start());
              setEditing(true);
            }}
          >
            ✎
          </button>
        </span>
      )}
      {error && (
        <span role="alert" className="text-xs text-danger-text">
          {error}
        </span>
      )}
    </span>
  );
}

/**
 * How a custom field is changed in a list cell, or null for the kinds that need their own editor (several choices, a person, a
 * linked record, an address, a time of day). Booleans are a Yes/No choice.
 */
export function customInline(f: CustomField, value: unknown): { kind: InlineKind; options?: { value: string; label: string }[]; raw: string | number | null; send: (v: string | number | null) => unknown } | null {
  const has = value !== null && value !== undefined && value !== '';
  switch (f.type) {
    case 'text':
    case 'url':
      return { kind: 'text', raw: has ? String(value) : null, send: (v) => v };
    case 'number':
      return { kind: 'number', raw: has ? Number(value) : null, send: (v) => v };
    case 'money':
      return { kind: 'money', raw: has ? Number(value) : null, send: (v) => v };
    case 'date':
      return { kind: 'date', raw: has ? String(value) : null, send: (v) => v };
    case 'list':
      return { kind: 'select', options: f.options.map((o) => ({ value: o.code, label: o.label })), raw: has ? String(value) : null, send: (v) => v };
    case 'boolean':
      return { kind: 'select', options: [{ value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }], raw: has ? String(!!value) : null, send: (v) => (v === null ? null : v === 'true') };
    default:
      return null;
  }
}
