'use client';

import { useEffect, useState } from 'react';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { parseRupees } from '@/lib/deals';
import type { Person } from '@/lib/tasks';

/** The lead list's less-used filters (CRM-34): expected value range, who added and who changed it, the web form it came from, and the campaign tags. */
export interface LeadMore {
  /** In rupees, as typed. */
  value_min: string;
  value_max: string;
  created_by: string;
  updated_by: string;
  /** A web form's id, or 'yes' for any form (CRM-01, CRM-03). */
  web_form: string;
  utm_source: string;
  utm_medium: string;
  utm_campaign: string;
}
export const NO_MORE: LeadMore = { value_min: '', value_max: '', created_by: '', updated_by: '', web_form: '', utm_source: '', utm_medium: '', utm_campaign: '' };

/** What the server wants: amounts in paise, blanks left out. An amount that is not a number is left out too. */
export function moreParams(m: LeadMore): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of ['value_min', 'value_max'] as const) {
    const paise = m[k].trim() ? parseRupees(m[k]) : null;
    if (paise !== null) out[k] = String(paise);
  }
  for (const k of ['created_by', 'updated_by', 'web_form', 'utm_source', 'utm_medium', 'utm_campaign'] as const) if (m[k].trim()) out[k] = m[k].trim();
  return out;
}
/** The same filters read back from a saved view, where amounts are paise. */
export function moreFromView(f: Record<string, string | undefined>): LeadMore {
  const rupees = (v?: string) => (v && /^\d+$/.test(v) ? String(Number(v) / 100) : '');
  return {
    value_min: rupees(f.value_min),
    value_max: rupees(f.value_max),
    created_by: f.created_by ?? '',
    updated_by: f.updated_by ?? '',
    web_form: f.web_form ?? '',
    utm_source: f.utm_source ?? '',
    utm_medium: f.utm_medium ?? '',
    utm_campaign: f.utm_campaign ?? '',
  };
}
export const moreCount = (m: LeadMore) => Object.keys(moreParams(m)).length;

const box = 'h-9 rounded-md border border-line bg-surface px-3 text-base focus-visible:outline-none focus-visible:ring';

/** Text boxes wait for a pause in typing before they ask the server. */
function Typed({ label, value, onCommit, placeholder, inputMode }: { label: string; value: string; onCommit: (v: string) => void; placeholder?: string; inputMode?: 'decimal' }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  useEffect(() => {
    if (draft === value) return;
    const t = setTimeout(() => onCommit(draft), 400);
    return () => clearTimeout(t);
  }, [draft, value, onCommit]);
  return (
    <label className="flex flex-col gap-1 text-sm text-ink-500">
      {label}
      <input className={cn(box, 'w-full text-ink')} value={draft} inputMode={inputMode} placeholder={placeholder} onChange={(e) => setDraft(e.target.value)} />
    </label>
  );
}

/** The company's forms that make leads, by name. A form chosen earlier (a saved view) stays a choice after it is deleted. */
function WebFormSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [forms, setForms] = useState<{ id: string; name: string; for_leads?: boolean }[] | null>(null);
  useEffect(() => {
    api<{ forms: { id: string; name: string; for_leads?: boolean }[] }>('/lead-forms')
      .then((d) => setForms(d.forms))
      .catch(() => setForms([]));
  }, []);
  const choices = (forms ?? []).filter((f) => f.for_leads !== false || f.id === value).sort((a, b) => a.name.localeCompare(b.name));
  if (choices.length === 0 && !value) return null;
  return (
    <label className="flex flex-col gap-1 text-sm text-ink-500">
      Web form
      <select aria-label="Web form" className={cn(box, 'w-full text-ink')} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">All leads</option>
        <option value="yes">Any web form</option>
        {value && value !== 'yes' && !choices.some((f) => f.id === value) && <option value={value}>{forms === null ? 'Loading…' : 'A form that was deleted'}</option>}
        {choices.map((f) => (
          <option key={f.id} value={f.id}>
            {f.name}
          </option>
        ))}
      </select>
    </label>
  );
}

/** onChange gets only what changed, to be merged into the current filters: two boxes settling at once must not undo each other. */
export function LeadMoreFilters({ value, onChange, people }: { value: LeadMore; onChange: (patch: Partial<LeadMore>) => void; people: Person[] }) {
  const n = moreCount(value);
  const set = (k: keyof LeadMore) => (v: string) => onChange({ [k]: v });
  const personSelect = (k: 'created_by' | 'updated_by', label: string, none: string) => (
    <label className="flex flex-col gap-1 text-sm text-ink-500">
      {label}
      <select aria-label={label} className={cn(box, 'w-full text-ink')} value={value[k]} onChange={(e) => set(k)(e.target.value)}>
        <option value="">Anyone</option>
        <option value="none">{none}</option>
        {people.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <details className="w-full rounded-md border border-line bg-surface px-3 py-2" open={n > 0 || undefined}>
      <summary className="cursor-pointer text-sm font-medium">More filters{n > 0 ? ` (${n})` : ''}</summary>
      <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Typed label="Expected value from (₹)" inputMode="decimal" value={value.value_min} onCommit={set('value_min')} placeholder="0" />
        <Typed label="Expected value up to (₹)" inputMode="decimal" value={value.value_max} onCommit={set('value_max')} placeholder="No limit" />
        {personSelect('created_by', 'Added by', 'A web form or a job')}
        {personSelect('updated_by', 'Last changed by', 'Nobody yet')}
        <WebFormSelect value={value.web_form} onChange={set('web_form')} />
        <Typed label="UTM source" value={value.utm_source} onCommit={set('utm_source')} placeholder="google, newsletter…" />
        <Typed label="UTM medium" value={value.utm_medium} onCommit={set('utm_medium')} placeholder="cpc, email…" />
        <Typed label="UTM campaign" value={value.utm_campaign} onCommit={set('utm_campaign')} />
      </div>
    </details>
  );
}

/** The campaign tags on a lead's form: five short text boxes, folded away until needed. */
export function UtmFields({ value, onChange }: { value: Record<'utm_source' | 'utm_medium' | 'utm_campaign' | 'utm_content' | 'utm_term', string>; onChange: (k: 'utm_source' | 'utm_medium' | 'utm_campaign' | 'utm_content' | 'utm_term', v: string) => void }) {
  const any = Object.values(value).some(Boolean);
  const labels: Record<keyof typeof value, string> = { utm_source: 'UTM source', utm_medium: 'UTM medium', utm_campaign: 'UTM campaign', utm_content: 'UTM content', utm_term: 'UTM term' };
  return (
    <details open={any || undefined} className="rounded-md border border-line px-3 py-2">
      <summary className="cursor-pointer text-sm font-medium">Campaign tags (UTM)</summary>
      <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2">
        {(Object.keys(labels) as (keyof typeof labels)[]).map((k) => (
          <label key={k} className="flex flex-col gap-1 text-sm text-ink-500">
            {labels[k]}
            <input className={cn(box, 'w-full text-ink')} maxLength={200} value={value[k]} onChange={(e) => onChange(k, e.target.value)} />
          </label>
        ))}
      </div>
    </details>
  );
}
