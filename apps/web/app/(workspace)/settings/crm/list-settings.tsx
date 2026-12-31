'use client';

import { useState } from 'react';
import { Button } from '@/components/ui';
import { api } from '@/lib/api';
import { useOnce } from '@/lib/use-once';

export interface ListChoices {
  default_lead_view: 'list' | 'board';
  default_deal_view: 'list' | 'board';
  default_invoice_view: 'list' | 'board';
  close_on_convert: string[];
  relative_times: boolean;
  hide_status_days: number | null;
  name_format: 'first_last' | 'salutation_last' | 'last_first';
}

const LISTS = [['default_lead_view', 'Leads'], ['default_deal_view', 'Deals'], ['default_invoice_view', 'Quotes and invoices']] as const;
const KINDS = [['call', 'Calls'], ['meeting', 'Meetings'], ['todo', 'To-dos'], ['email', 'Emails']] as const;

/** How the lists open, and which planned activities a lead's conversion marks done. */
export function ListSettings({ data, canEdit, onSaved }: { data: ListChoices; canEdit: boolean; onSaved: (patch: ListChoices) => void }) {
  const [f, setF] = useState<ListChoices>(data);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, once] = useOnce();
  const change = (patch: Partial<ListChoices>) => {
    setF((x) => ({ ...x, ...patch }));
    setNotice(null);
  };
  const save = () =>
    once(async () => {
      setNotice(null);
      try {
        const { default_lead_view, default_deal_view, default_invoice_view, close_on_convert, relative_times, hide_status_days, name_format } = f;
        const body = { default_lead_view, default_deal_view, default_invoice_view, close_on_convert, relative_times, hide_status_days, name_format };
        await api('/crm-settings', { method: 'PUT', body });
        onSaved(body);
        setNotice({ ok: true, text: 'Saved.' });
      } catch (err) {
        setNotice({ ok: false, text: err instanceof Error ? err.message : 'Could not save' });
      }
    });
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4" aria-labelledby="lists-title">
      <h2 id="lists-title" className="text-lg font-semibold">
        Lists and conversion
      </h2>
      <p className="text-base text-ink-500">How each list opens for someone who has no default view of their own.</p>
      <fieldset disabled={!canEdit} className="flex flex-col gap-3">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {LISTS.map(([key, label]) => (
            <label key={key} className="flex flex-col gap-1">
              <span className="text-sm font-medium text-ink-700">{label}</span>
              <select className="h-9 rounded-md border border-line bg-surface px-3 text-base focus-visible:outline-none focus-visible:ring" value={f[key]} onChange={(e) => change({ [key]: e.target.value as 'list' | 'board' })}>
                <option value="list">List</option>
                <option value="board">Board</option>
              </select>
            </label>
          ))}
        </div>
        <p className="text-base text-ink-500">When a lead is converted, mark these planned activities done. The others move to the new record still open.</p>
        <div className="flex flex-wrap gap-4">
          {KINDS.map(([kind, label]) => (
            <label key={kind} className="flex items-center gap-2 text-base">
              <input type="checkbox" checked={f.close_on_convert.includes(kind)} onChange={(e) => change({ close_on_convert: e.target.checked ? [...f.close_on_convert, kind] : f.close_on_convert.filter((k) => k !== kind) })} />
              {label}
            </label>
          ))}
        </div>
        <label className="flex items-center gap-2 text-base">
          <input type="checkbox" checked={f.relative_times} onChange={(e) => change({ relative_times: e.target.checked })} />
          Show when records were added or changed as “3 hours ago” on lists
        </label>
        <label className="flex max-w-xs flex-col gap-1">
          <span className="text-sm font-medium text-ink-700">Stop marking a to-do overdue on cards after</span>
          <select className="h-9 rounded-md border border-line bg-surface px-3 text-base focus-visible:outline-none focus-visible:ring" value={f.hide_status_days ?? ''} onChange={(e) => change({ hide_status_days: e.target.value ? Number(e.target.value) : null })}>
            <option value="">Never</option>
            <option value="30">30 days</option>
            <option value="60">60 days</option>
            <option value="90">90 days</option>
          </select>
        </label>
        <label className="flex max-w-xs flex-col gap-1">
          <span className="text-sm font-medium text-ink-700">How names of leads and contacts are written</span>
          <select className="h-9 rounded-md border border-line bg-surface px-3 text-base focus-visible:outline-none focus-visible:ring" value={f.name_format} onChange={(e) => change({ name_format: e.target.value as ListChoices['name_format'] })}>
            <option value="first_last">First name, last name: Amit Sharma</option>
            <option value="salutation_last">Salutation, last name: Mr. Sharma</option>
            <option value="last_first">Last name, first name: Sharma Amit</option>
          </select>
        </label>
        <p className="text-sm text-ink-500">Only what you see on screen changes. Emails, printed documents and Excel files keep the full name. Someone without a salutation or last name also keeps it.</p>
      </fieldset>
      {notice && (
        <p role={notice.ok ? 'status' : 'alert'} className={notice.ok ? 'text-sm text-success-strong' : 'text-sm text-danger-text'}>
          {notice.text}
        </p>
      )}
      {canEdit && (
        <div>
          <Button variant="primary" disabled={busy} onClick={() => void save()}>
            Save
          </Button>
        </div>
      )}
    </section>
  );
}
