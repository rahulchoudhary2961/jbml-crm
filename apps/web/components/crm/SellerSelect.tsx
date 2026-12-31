'use client';

import { Button, Labeled, fieldClass } from '@/components/ui';
import { useOwnCompanies } from '@/lib/own-companies';

/** A seller kept in a setting, of a web form or a rule (CRM-11): empty is the default seller, "main" the company profile. Shown while there is more than one company, or one is chosen. */
export function SellerSetting({ label = 'My company', hint, value, onChange }: { label?: string; hint?: string; value: string | null; onChange: (v: string | null) => void }) {
  const { data, error, load } = useOwnCompanies();
  if (error) return <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-warning-strong">Your companies could not load. <Button type="button" size="sm" onClick={() => void load()}>Try again</Button></p>;
  const active = data?.companies.filter((c) => c.is_active || c.id === value) ?? [];
  if (!data || (!active.length && !value)) return null;
  return (
    <Labeled label={label}>
      <select className={fieldClass} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">The default seller</option>
        <option value="main">{data.main.name}</option>
        {active.map((c) => <option key={c.id} value={c.id}>{c.name}{c.is_active ? '' : ' (switched off)'}</option>)}
        {value && value !== 'main' && !active.some((c) => c.id === value) && <option value={value}>A deleted company</option>}
      </select>
      {hint && <span className="text-xs text-ink-500">{hint}</span>}
    </Labeled>
  );
}

/** Which of our own companies issues a document (CRM-11). Nothing shows while there is only one. `value` undefined is the default seller. */
export function SellerSelect({ value, hint, disabled, onChange }: { value: string | null | undefined; hint?: string; disabled?: boolean; onChange: (id: string | null) => void }) {
  const { data, error, load } = useOwnCompanies();
  if (error)
    return (
      <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-warning-strong">
        Your companies could not load, so the default seller issues this. <Button type="button" size="sm" onClick={() => void load()}>Try again</Button>
      </p>
    );
  const active = data?.companies.filter((c) => c.is_active || c.id === value) ?? [];
  if (!data || !active.length) return null;
  const chosen = value === undefined ? data.default_seller_id : value;
  const state = (s: string | null) => (s ? ` · ${data.states[s] ?? s}` : '');
  return (
    <div className="flex flex-col gap-1">
      <Labeled label="My company">
        <select className={fieldClass} disabled={disabled} value={chosen ?? 'main'} onChange={(e) => onChange(e.target.value === 'main' ? null : e.target.value)}>
          <option value="main">{data.main.name}{state(data.main.state)}</option>
          {active.map((c) => <option key={c.id} value={c.id}>{c.name}{state(c.state)}</option>)}
        </select>
      </Labeled>
      {hint && <p className="text-xs text-ink-500">{hint}</p>}
    </div>
  );
}
