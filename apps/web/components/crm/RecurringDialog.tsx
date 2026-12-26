'use client';

import { useState } from 'react';
import { Button, Labeled, Modal, fieldBase, fieldClass } from '@/components/ui';
import { api } from '@/lib/api';
import { currencyOf, parseAmount, useCurrencies } from '@/lib/currencies';
import { formatMoney, plural } from '@/lib/format';
import { carriesText, istTomorrow, runsOnce, type RecurringDeal } from '@/lib/recurring';
import type { Person } from '@/lib/tasks';

/** Shown when the deal a schedule came from has other products or another amount by now: one button gives the schedule those. */
export function TakeAgain({ template, from, canChange, onTaken }: { template: RecurringDeal; from: 'this deal' | 'the deal'; canChange: boolean; onTaken: (t: RecurringDeal) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (template.same_as_deal !== false) return null;
  const take = async () => {
    setBusy(true);
    setError('');
    try {
      onTaken(await api<RecurringDeal>(`/recurring-deals/${template.id}/refresh`, { method: 'POST' }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
    }
    setBusy(false);
  };
  return (
    <div className="flex flex-col items-start gap-2 rounded-md border border-warning-line bg-warning-faint p-3">
      <p className="text-sm text-warning-strong">
        {from === 'this deal' ? 'This deal' : 'The deal it was made from'} has other products or another amount now. New deals still get what the schedule has.
      </p>
      {canChange && (
        <Button size="sm" loading={busy} className="h-auto whitespace-normal py-1 text-left" onClick={() => void take()}>
          Take the products and amount from {from} again
        </Button>
      )}
      {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
    </div>
  );
}

/**
 * Makes a deal recurring (from a deal page) or changes a schedule (from the recurring list). A deal is made on its date at
 * 00:00 India time; a schedule that starts in the past begins from today.
 */
export function RecurringDialog({
  dealId,
  carries,
  template: first,
  people,
  onClose,
  onSaved,
}: {
  dealId?: string;
  /** For a new schedule: the amount and products of the deal it is made from. */
  carries?: Pick<RecurringDeal, 'value' | 'currency' | 'products_count'> | null;
  template?: RecurringDeal;
  people: Person[];
  onClose: () => void;
  onSaved: (notice?: string) => void;
}) {
  const currencies = useCurrencies();
  const [template, setTemplate] = useState(first);
  const cur = currencyOf(currencies, template?.currency);
  // How many decimals another currency has comes with the list; until then its amount can be read but not typed.
  const known = !template || template.currency === 'INR' || currencies !== null;
  const [every, setEvery] = useState(String(template?.every ?? 1));
  const [unit, setUnit] = useState<string>(template?.unit ?? 'months');
  const [start, setStart] = useState(template?.start_date ?? istTomorrow());
  const [once, setOnce] = useState(template ? runsOnce(template) : false);
  const [wait, setWait] = useState(String(template?.wait_days ?? 0));
  // A new schedule gives its deals a week, as the usual length; one from before keeps having none until it is filled in.
  const [duration, setDuration] = useState(template ? (template.duration_days === null ? '' : String(template.duration_days)) : '7');
  const [endKind, setEndKind] = useState<string>(template?.end_kind ?? 'never');
  const [maxRuns, setMaxRuns] = useState(String(template?.max_runs ?? 12));
  const [endDate, setEndDate] = useState(template?.end_date ?? '');
  const [name, setName] = useState(template?.name ?? '');
  /** What was typed as the amount; null while it is as saved, so that saving other changes never touches it. */
  const [typed, setTyped] = useState<string | null>(null);
  const saved = template && template.value !== null && (template.value !== 0 || template.value_manual) ? String(template.value / 10 ** cur.decimals) : '';
  const [owner, setOwner] = useState(template?.owner_id ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const schedule = {
      ...(once
        ? { every: 1, unit: 'days', start_date: start, end_kind: 'after', max_runs: 1 }
        : {
            every: Number(every),
            unit,
            start_date: start,
            end_kind: endKind,
            ...(endKind === 'after' ? { max_runs: Number(maxRuns) } : {}),
            ...(endKind === 'on' ? { end_date: endDate } : {}),
          }),
      wait_days: Number(wait || 0),
      duration_days: duration === '' ? null : Number(duration),
    };
    setBusy(true);
    setError('');
    try {
      if (template) {
        const amount = typed === null ? null : parseAmount(typed, cur.decimals);
        if (typed?.trim() && amount === null) throw new Error('Enter the value as a number, such as 1250.50');
        await api(`/recurring-deals/${template.id}`, { method: 'PATCH', body: { ...schedule, name, ...(typed === null ? {} : { value: amount }), owner_id: owner || null } });
      } else {
        await api('/recurring-deals', { method: 'POST', body: { deal_id: dealId, ...schedule } });
      }
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
      setBusy(false);
    }
  };

  return (
    <Modal title={template ? 'Change recurring deal' : 'Make this deal recurring'} onClose={onClose}>
      <form onSubmit={save} className="flex flex-col gap-3">
        {!template && (
          <p className="text-base text-ink-500">
            A new deal is made from this one&apos;s current details on each date
            {carries ? <>: <span className="font-medium text-ink">{carriesText(currencies, carries)}</span></> : ''}. You can change the details later.
          </p>
        )}
        {template && (
          <>
            <Labeled label="Deal name"><input className={fieldClass} value={name} onChange={(e) => setName(e.target.value)} required /></Labeled>
            <div className="grid grid-cols-2 gap-3">
              <Labeled label={`Value (${cur.symbol})`}>
                <input
                  inputMode="decimal"
                  className={fieldClass}
                  value={typed ?? saved}
                  disabled={!known}
                  aria-describedby={template.products_count ? 'repeat-products' : undefined}
                  onChange={(e) => setTyped(e.target.value)}
                />
              </Labeled>
              <Labeled label="Owner">
                <select className={fieldClass} value={owner} onChange={(e) => setOwner(e.target.value)}>
                  <option value="">Nobody</option>
                  {people.filter((p) => p.status !== 'deactivated' || p.id === template.owner_id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </Labeled>
            </div>
            {template.products_count > 0 && (
              <p id="repeat-products" className="text-sm text-ink-500">
                Each new deal also gets {plural(template.products_count, 'product')}, {formatMoney(template.products_total, cur)} in all. Leave the value empty to use that total.
              </p>
            )}
            <TakeAgain
              template={template}
              from="the deal"
              canChange
              onTaken={(t) => {
                setTemplate(t);
                setTyped(null);
                onSaved(`New deals now get ${carriesText(currencies, t)}.`);
              }}
            />
          </>
        )}
        <fieldset className="flex flex-wrap gap-4">
          <legend className="mb-1 text-sm font-medium text-ink-700">Repeat</legend>
          <label className="flex items-center gap-2 text-base"><input type="radio" name="how" checked={!once} onChange={() => setOnce(false)} /> On a schedule</label>
          <label className="flex items-center gap-2 text-base"><input type="radio" name="how" checked={once} onChange={() => setOnce(true)} /> Only once, on a date</label>
        </fieldset>
        {!once && <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium text-ink-700">Repeat every</legend>
          <div className="flex gap-2">
            <input aria-label="Number" type="number" min={1} max={365} className={`${fieldBase} w-24`} value={every} onChange={(e) => setEvery(e.target.value)} required />
            <select aria-label="Unit" className={fieldClass} value={unit} onChange={(e) => setUnit(e.target.value)}>
              <option value="days">days</option>
              <option value="weeks">weeks</option>
              <option value="months">months</option>
              <option value="years">years</option>
            </select>
          </div>
        </fieldset>}
        <Labeled label={once ? 'Make the deal on' : 'First deal on'}><input type="date" className={fieldClass} value={start} onChange={(e) => setStart(e.target.value)} required /></Labeled>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <Labeled label="Wait before it starts (days)"><input type="number" min={0} max={365} className={fieldClass} value={wait} onChange={(e) => setWait(e.target.value)} /></Labeled>
          <Labeled label="How long it is open (days)"><input type="number" min={1} max={3650} className={fieldClass} value={duration} placeholder="No close date" onChange={(e) => setDuration(e.target.value)} /></Labeled>
        </div>
        <p className="text-sm text-ink-500">The deal is made on its date. Waiting sets a later start date, so papers can be got ready first. The length sets its expected close date.</p>
        {!once && <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium text-ink-700">Stop</legend>
          <label className="flex items-center gap-2 text-base"><input type="radio" name="end" checked={endKind === 'never'} onChange={() => setEndKind('never')} /> Never</label>
          <label className="flex items-center gap-2 text-base">
            <input type="radio" name="end" checked={endKind === 'after'} onChange={() => setEndKind('after')} /> After
            <input aria-label="Number of deals" type="number" min={1} max={1000} disabled={endKind !== 'after'} className={`${fieldBase} w-24`} value={maxRuns} onChange={(e) => setMaxRuns(e.target.value)} /> deals
          </label>
          <label className="flex items-center gap-2 text-base">
            <input type="radio" name="end" checked={endKind === 'on'} onChange={() => setEndKind('on')} /> On
            <input aria-label="End date" type="date" disabled={endKind !== 'on'} className={`${fieldBase} w-44`} value={endDate} onChange={(e) => setEndDate(e.target.value)} required={endKind === 'on'} />
          </label>
        </fieldset>}
        <p className="text-sm text-ink-500">Dates are India dates. A deal is made at the start of its day. A month with no matching day (31st) uses its last day.</p>
        {error && <p role="alert" className="rounded-md border border-danger-line bg-danger-faint p-2 text-base text-danger-strong">{error}</p>}
        <div className="flex gap-2">
          <Button type="submit" variant="primary" loading={busy}>{template ? 'Save' : 'Make recurring'}</Button>
          <Button type="button" onClick={onClose}>Cancel</Button>
        </div>
      </form>
    </Modal>
  );
}
