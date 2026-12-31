'use client';

import { Button, Labeled, fieldClass } from '@/components/ui';
import { useOwnCompanies } from '@/lib/own-companies';

/** Which of our own companies issues a document (CRM-11). Nothing shows while there is only one. `value` undefined is the default seller. */
export function SellerSelect({ value, hint, onChange }: { value: string | null | undefined; hint?: string; onChange: (id: string | null) => void }) {
  const { data, error, load } = useOwnCompanies();
  if (error)
    return (
      <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-warning-strong">
        Your companies could not load, so the default seller issues this. <Button type="button" size="sm" onClick={() => void load()}>Try again</Button>
      </p>
    );
  const active = data?.companies.filter((c) => c.is_active) ?? [];
  if (!data || !active.length) return null;
  const chosen = value === undefined ? data.default_seller_id : value;
  const state = (s: string | null) => (s ? ` · ${data.states[s] ?? s}` : '');
  return (
    <div className="flex flex-col gap-1">
      <Labeled label="My company">
        <select className={fieldClass} value={chosen ?? 'main'} onChange={(e) => onChange(e.target.value === 'main' ? null : e.target.value)}>
          <option value="main">{data.main.name}{state(data.main.state)}</option>
          {active.map((c) => <option key={c.id} value={c.id}>{c.name}{state(c.state)}</option>)}
        </select>
      </Labeled>
      {hint && <p className="text-xs text-ink-500">{hint}</p>}
    </div>
  );
}
