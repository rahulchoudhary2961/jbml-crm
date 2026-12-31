'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';

/** What to do with the leads in progress when the company starts working without leads (CRM-38). */
export interface ConvertChoice {
  convert: boolean;
  client: 'both' | 'contact' | 'company';
  pipeline_id: string;
  complete_activities: boolean;
}

export const KEEP_LEADS: ConvertChoice = { convert: false, client: 'both', pipeline_id: '', complete_activities: false };

export interface ConvertOutcome {
  converted: number;
  failed: { id: string; name: string; reason: string }[];
}

/** Sends the leads in batches, so a long run shows how far it is and one bad lead does not stop the rest. */
export async function convertLeads(ids: string[], choice: ConvertChoice, onDone: (done: number) => void): Promise<ConvertOutcome> {
  const out: ConvertOutcome = { converted: 0, failed: [] };
  for (let i = 0; i < ids.length; i += 50) {
    const batch = ids.slice(i, i + 50);
    try {
      const r = await api<{ converted: number; skipped: ConvertOutcome['failed'] }>('/leads/bulk-convert', {
        method: 'POST',
        body: { ids: batch, options: { client: choice.client, pipeline_id: choice.pipeline_id || undefined, complete_activities: choice.complete_activities } },
      });
      out.converted += r.converted;
      out.failed.push(...r.skipped);
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'Could not convert';
      out.failed.push(...batch.map((id) => ({ id, name: 'Lead', reason })));
    }
    onDone(Math.min(i + 50, ids.length));
  }
  return out;
}

export function ActiveLeadsChoice({ count, choice, onChange }: { count: number; choice: ConvertChoice; onChange: (c: ConvertChoice) => void }) {
  const [pipelines, setPipelines] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    api<{ id: string; name: string }[]>('/deals/pipelines')
      .then(setPipelines)
      .catch(() => {});
  }, []);
  const set = (patch: Partial<ConvertChoice>) => onChange({ ...choice, ...patch });
  const field = 'h-9 max-w-xs rounded-md border border-line bg-surface px-3 text-base focus-visible:outline-none focus-visible:ring';
  return (
    <fieldset className="flex flex-col gap-2 rounded-md border border-line p-3">
      <legend className="px-1 text-sm font-medium text-ink-700">
        {count} {count === 1 ? 'lead is' : 'leads are'} still in progress
      </legend>
      <label className="flex items-center gap-2 text-base">
        <input type="radio" name="convert-active" checked={!choice.convert} onChange={() => set({ convert: false })} />
        Keep them as leads, out of sight until you switch back
      </label>
      <label className="flex items-center gap-2 text-base">
        <input type="radio" name="convert-active" checked={choice.convert} onChange={() => set({ convert: true })} />
        Convert them into deals now
      </label>
      {choice.convert && (
        <div className="flex flex-col gap-2 pl-6">
          <label className="flex flex-col gap-1">
            <span className="text-sm font-medium text-ink-700">Make the client a</span>
            <select className={field} value={choice.client} onChange={(e) => set({ client: e.target.value as ConvertChoice['client'] })}>
              <option value="both">Contact and company</option>
              <option value="contact">Contact only</option>
              <option value="company">Company only</option>
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-sm font-medium text-ink-700">Pipeline for the new deals</span>
            <select className={field} value={choice.pipeline_id} onChange={(e) => set({ pipeline_id: e.target.value })}>
              <option value="">Default pipeline</option>
              {pipelines.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2 text-base">
            <input type="checkbox" checked={choice.complete_activities} onChange={(e) => set({ complete_activities: e.target.checked })} />
            Mark their planned activities as done
          </label>
          <p className="text-sm text-ink-500">
            A lead with no company becomes a contact. Your automation rules and workflows for new deals run for these deals too. Converting cannot be undone.
          </p>
        </div>
      )}
    </fieldset>
  );
}

export function ConvertResult({ outcome }: { outcome: ConvertOutcome }) {
  return (
    <div role="status" className="flex flex-col gap-1 text-sm">
      <p className="text-success-strong">
        {outcome.converted} {outcome.converted === 1 ? 'lead' : 'leads'} converted.
      </p>
      {outcome.failed.length > 0 && (
        <>
          <p className="text-danger-text">{outcome.failed.length} could not be converted and are still leads. To fix them, switch back to “With leads”.</p>
          <ul className="max-h-40 list-disc overflow-y-auto pl-5 text-ink-500">
            {outcome.failed.map((f) => (
              <li key={f.id}>
                {f.name}: {f.reason}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
