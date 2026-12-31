'use client';

import { useEffect } from 'react';
import { Button, Labeled, Skeleton, fieldClass } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { askedOf, useDetailTemplates, type ClientDetails } from '@/lib/detail-templates';

const EXAMPLE: Record<string, string> = { gstin: '27AAPFU0939F1ZV', pan: 'AAPFU0939F', cin: 'U72900MH2015PTC123456', llpin: 'AAB-1234', tan: 'MUMA12345B', udyam: 'UDYAM-MH-01-0001234' };

/**
 * The legal details on a contact's or company's form (CRM-08): choose the kind of client, then fill in its fields. A new client starts
 * with the company's default kind. `value` is null until something is known, and then nothing is sent.
 */
export function ClientDetailsFields({ kind, isNew, value, onChange }: { kind: 'contact' | 'company'; isNew: boolean; value: ClientDetails | null; onChange: (v: ClientDetails) => void }) {
  const { data, error, load } = useDetailTemplates();
  const start = data?.templates.find((t) => t.is_active && (kind === 'contact' ? t.contact_default : t.company_default));
  useEffect(() => {
    if (isNew && !value && start) onChange({ detail_template_id: start.id, details: {} });
  }, [isNew, value, start, onChange]);

  if (error)
    return (
      <p className="flex items-center gap-2 text-sm text-danger-text" role="alert">
        The client’s legal details could not load. <Button size="sm" type="button" onClick={load}>Try again</Button>
      </p>
    );
  if (!data) return <Skeleton className="h-10 w-full" />;
  // One that was switched off stays on the clients that use it.
  const choices = data.templates.filter((t) => t.is_active || t.id === value?.detail_template_id);
  if (!choices.length) return null;
  const chosen = data.templates.find((t) => t.id === value?.detail_template_id);
  const details = value?.details ?? {};
  return (
    <fieldset className="flex flex-col gap-3 rounded-md border border-line p-3">
      <legend className="px-1 text-sm font-medium text-ink-700">Legal details</legend>
      <Labeled label="Kind of client">
        <select className={fieldClass} value={value?.detail_template_id ?? ''} onChange={(e) => onChange({ detail_template_id: e.target.value || null, details })}>
          <option value="">Not set</option>
          {choices.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      </Labeled>
      {chosen && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {askedOf(data, chosen, kind).map((f) => (
            <Labeled key={f.code} label={f.label}>
              <input className={cn(fieldClass, f.code in EXAMPLE && 'uppercase')} maxLength={500} value={details[f.code] ?? ''} placeholder={EXAMPLE[f.code]} onChange={(e) => onChange({ detail_template_id: chosen.id, details: { ...details, [f.code]: e.target.value } })} />
            </Labeled>
          ))}
        </div>
      )}
    </fieldset>
  );
}

/** The filled-in legal details on a client's panel. */
export function ClientDetailsList({ kind, value }: { kind: 'contact' | 'company'; value: Partial<ClientDetails> }) {
  const { data } = useDetailTemplates();
  const t = data?.templates.find((x) => x.id === value.detail_template_id);
  if (!data || !t) return null;
  return askedOf(data, t, kind)
    .filter((f) => value.details?.[f.code])
    .map((f) => (
      <div key={f.code}>
        <dt className="text-xs text-ink-500">{f.label}</dt>
        <dd className="whitespace-pre-wrap break-words text-ink">{value.details![f.code]}</dd>
      </div>
    ));
}
