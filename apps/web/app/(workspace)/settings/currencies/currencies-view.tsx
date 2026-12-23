'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Button, Labeled, Modal, Skeleton, StatusChip, fieldClass, confirmAction } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useAccess } from '@/lib/access';
import { setCurrencies, type Currency, type CurrencyList } from '@/lib/currencies';
import { formatDay } from '@/lib/deals';
import { formatMoney } from '@/lib/format';
import { useOnce } from '@/lib/use-once';
import { ErrorState, StateBox } from '../../tasks/task-ui';

interface Rate {
  rate_date: string;
  rate: string;
  created_at: string;
}

/** "1 USD = ₹90.25" */
const rateText = (c: Pick<Currency, 'code' | 'rate'>) => (c.rate ? `1 ${c.code} = ₹${Number(c.rate).toLocaleString('en-IN', { maximumFractionDigits: 6 })}` : '—');

/**
 * Settings → Currencies (CRM-42). INR is the base. Every other currency has a rate to ₹ with a history by date, so a deal is counted in
 * reports at the rate of the day it was won. Everyone sees the list; the "CRM settings" right changes it.
 */
export function CurrenciesView() {
  const access = useAccess();
  const canChange = !access || access.rights.crm_settings === true;
  const [data, setData] = useState<CurrencyList | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const [rates, setRates] = useState<Currency | null>(null);
  const [editing, setEditing] = useState<Currency | null>(null);
  const [showOff, setShowOff] = useState(false);

  const load = useCallback(async () => {
    try {
      const d = await api<CurrencyList>('/currencies');
      setData(d);
      setCurrencies(d);
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, []);
  useEffect(() => {
    // Loading the list when the page opens is what this effect is for.
    void load();
  }, [load]);

  const took = (d: CurrencyList, text: string) => {
    setData(d);
    setCurrencies(d);
    setNotice({ ok: true, text });
  };
  const failed = (err: unknown) => setNotice({ ok: false, text: err instanceof Error ? err.message : 'Could not save' });

  const toggle = async (c: Currency) => {
    try {
      took(await api<CurrencyList>(`/currencies/${c.code}`, { method: 'PUT', body: { is_active: !c.is_active } }), c.is_active ? `${c.code} switched off. Records that use it keep it.` : `${c.code} switched on.`);
    } catch (err) {
      failed(err);
    }
  };
  const remove = async (c: Currency) => {
    if (!(await confirmAction(`Remove ${c.code} and its rates?`))) return;
    try {
      took(await api<CurrencyList>(`/currencies/${c.code}`, { method: 'DELETE' }), `${c.code} removed.`);
    } catch (err) {
      failed(err);
    }
  };

  const list = data?.currencies ?? [];
  const shown = list.filter((c) => showOff || c.is_active);
  const atLimit = data ? list.length >= data.max : false;

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href="/settings" className="text-sm text-primary hover:underline">
            ← Settings
          </Link>
          <h1 className="text-3xl font-semibold">Currencies</h1>
          <p className="max-w-2xl text-base text-ink-500">
            Deals and leads can be in other currencies. Reports add everything up in rupees, at the rate of the day each deal was won. Quotes and invoices stay in rupees.
          </p>
        </div>
        {canChange && data && (
          <Button variant="primary" disabled={atLimit} onClick={() => setAdding(true)}>
            Add currency
          </Button>
        )}
      </div>
      {!canChange && <p className="rounded-lg border border-line bg-surface-subtle p-3 text-sm text-ink-700">You can see the currencies. Only people with the “CRM settings” right can change them.</p>}
      {atLimit && <p role="status" className="rounded-lg border border-line bg-surface-subtle p-3 text-sm">You have {data?.max} currencies, the most a company can have. Remove one you no longer use to add another.</p>}
      {notice && (
        <p role={notice.ok ? 'status' : 'alert'} className={notice.ok ? 'text-sm text-ink-700' : 'text-sm text-danger-text'}>
          {notice.text}
        </p>
      )}

      {error ? (
        <ErrorState error={error} onRetry={() => void load()} what="currencies" />
      ) : data === null ? (
        <div className="flex flex-col gap-2" aria-busy="true">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : (
        <>
          {list.length === 1 && (
            <StateBox title="Only rupees so far" action={canChange ? <Button onClick={() => setAdding(true)}>Add a currency</Button> : undefined}>
              Add the currencies your clients pay in, like US dollars or euros, with today&apos;s rate to the rupee.
            </StateBox>
          )}
          {list.some((c) => !c.is_active) && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={showOff} onChange={(e) => setShowOff(e.target.checked)} /> Show switched-off currencies
            </label>
          )}
          {shown.length === 0 ? (
            <StateBox title="No currencies to show" action={<Button onClick={() => setShowOff(true)}>Show switched-off currencies</Button>} />
          ) : (
            <div className="overflow-x-auto rounded-lg border border-line bg-surface">
              <table className="w-full text-sm">
                <thead className="bg-surface-subtle text-ink-500">
                  <tr>
                    <th className="p-3 text-left">Currency</th>
                    <th className="p-3 text-left">Looks like</th>
                    <th className="p-3 text-left">Rate today</th>
                    <th className="p-3 text-left">Status</th>
                    <th className="p-3" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {shown.map((c) => (
                    <tr key={c.code} className="hover:bg-surface-subtle">
                      <td className="p-3">
                        <span className="font-mono font-semibold">{c.code}</span> <span className="text-ink-700">{c.name}</span>
                      </td>
                      <td className="whitespace-nowrap p-3 font-mono">{formatMoney(c.code === 'INR' ? 16788000 : 125050 * 10 ** (c.decimals - 2 < 0 ? 0 : c.decimals - 2), c)}</td>
                      <td className="whitespace-nowrap p-3">
                        {c.is_base ? (
                          <span className="text-ink-500">Base currency</span>
                        ) : (
                          <>
                            {rateText(c)}
                            {c.rate_date && <span className="text-ink-500"> · from {formatDay(c.rate_date)}</span>}
                          </>
                        )}
                      </td>
                      <td className="p-3">
                        <StatusChip tone={c.is_active ? 'success' : 'neutral'}>{c.is_active ? 'On' : 'Off'}</StatusChip>
                        {c.in_use && <span className="ml-2 text-xs text-ink-500">In use</span>}
                      </td>
                      <td className="whitespace-nowrap p-3 text-right">
                        {!c.is_base && (
                          <span className="flex justify-end gap-2">
                            <Button size="sm" onClick={() => setRates(c)}>
                              Rates
                            </Button>
                            {canChange && (
                              <>
                                <Button size="sm" onClick={() => setEditing(c)}>
                                  Edit
                                </Button>
                                <Button size="sm" onClick={() => void toggle(c)}>
                                  {c.is_active ? 'Switch off' : 'Switch on'}
                                </Button>
                                {!c.in_use && (
                                  <Button size="sm" variant="danger" onClick={() => void remove(c)}>
                                    Remove
                                  </Button>
                                )}
                              </>
                            )}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {adding && data && <AddCurrency list={data} onClose={() => setAdding(false)} onSaved={(d, t) => { setAdding(false); took(d, t); }} />}
      {editing && <EditCurrency currency={editing} onClose={() => setEditing(null)} onSaved={(d, t) => { setEditing(null); took(d, t); }} />}
      {rates && <RatesDialog currency={rates} today={data?.today ?? ''} canChange={canChange} onClose={() => { setRates(null); void load(); }} />}
    </div>
  );
}

function AddCurrency({ list, onClose, onSaved }: { list: CurrencyList; onClose: () => void; onSaved: (d: CurrencyList, text: string) => void }) {
  const have = new Set(list.currencies.map((c) => c.code));
  const choices = list.known.filter((k) => !have.has(k.code));
  const [f, setF] = useState({ code: choices[0]?.code ?? '', name: choices[0]?.name ?? '', symbol: choices[0]?.symbol ?? '', decimals: String(choices[0]?.decimals ?? 2), rate: '', rate_date: list.today });
  const [other, setOther] = useState(choices.length === 0);
  const [error, setError] = useState('');
  const [busy, once] = useOnce();
  const pick = (code: string) => {
    if (code === '__other') {
      setOther(true);
      setF({ ...f, code: '', name: '', symbol: '', decimals: '2' });
      return;
    }
    const k = list.known.find((x) => x.code === code);
    setOther(false);
    if (k) setF({ ...f, code: k.code, name: k.name, symbol: k.symbol, decimals: String(k.decimals) });
  };
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    void once(async () => {
      setError('');
      try {
        const d = await api<CurrencyList>('/currencies', { method: 'POST', body: { code: f.code, name: f.name, symbol: f.symbol, decimals: Number(f.decimals), rate: f.rate.replace(/,/g, ''), rate_date: f.rate_date } });
        onSaved(d, `${f.code.toUpperCase()} added.`);
      } catch (err) {
        setError(err instanceof ApiError && err.status === 402 ? 'You have the most currencies a company can have.' : err instanceof Error ? err.message : 'Could not add');
      }
    });
  };
  return (
    <Modal title="Add currency" onClose={onClose}>
      <form onSubmit={save} className="flex flex-col gap-3">
        <Labeled label="Currency">
          <select className={fieldClass} value={other ? '__other' : f.code} onChange={(e) => pick(e.target.value)}>
            {choices.map((k) => (
              <option key={k.code} value={k.code}>
                {k.code} · {k.name}
              </option>
            ))}
            <option value="__other">Another currency…</option>
          </select>
        </Labeled>
        {other && (
          <div className="grid grid-cols-2 gap-3">
            <Labeled label="Code (3 letters)">
              <input className={`${fieldClass} uppercase`} value={f.code} maxLength={3} onChange={(e) => setF({ ...f, code: e.target.value })} required />
            </Labeled>
            <Labeled label="Name">
              <input className={fieldClass} value={f.name} maxLength={60} onChange={(e) => setF({ ...f, name: e.target.value })} required />
            </Labeled>
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Labeled label="Symbol">
            <input className={fieldClass} value={f.symbol} maxLength={6} onChange={(e) => setF({ ...f, symbol: e.target.value })} required />
          </Labeled>
          <Labeled label="Decimals">
            <select className={fieldClass} value={f.decimals} onChange={(e) => setF({ ...f, decimals: e.target.value })}>
              {[0, 1, 2, 3].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </Labeled>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Labeled label={`₹ for 1 ${f.code || 'unit'}`}>
            <input className={fieldClass} inputMode="decimal" value={f.rate} onChange={(e) => setF({ ...f, rate: e.target.value })} placeholder="83.25" required />
          </Labeled>
          <Labeled label="Rate from">
            <input type="date" className={fieldClass} value={f.rate_date} max={list.today} onChange={(e) => setF({ ...f, rate_date: e.target.value })} />
          </Labeled>
        </div>
        {error && (
          <p role="alert" className="text-sm text-danger-text">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={busy}>
            Add currency
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function EditCurrency({ currency, onClose, onSaved }: { currency: Currency; onClose: () => void; onSaved: (d: CurrencyList, text: string) => void }) {
  const [f, setF] = useState({ name: currency.name, symbol: currency.symbol, decimals: String(currency.decimals) });
  const [error, setError] = useState('');
  const [busy, once] = useOnce();
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    void once(async () => {
      try {
        onSaved(await api<CurrencyList>(`/currencies/${currency.code}`, { method: 'PUT', body: { name: f.name, symbol: f.symbol, decimals: Number(f.decimals) } }), `${currency.code} saved.`);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not save');
      }
    });
  };
  return (
    <Modal title={`Edit ${currency.code}`} onClose={onClose}>
      <form onSubmit={save} className="flex flex-col gap-3">
        <Labeled label="Name">
          <input className={fieldClass} value={f.name} maxLength={60} onChange={(e) => setF({ ...f, name: e.target.value })} required />
        </Labeled>
        <div className="grid grid-cols-2 gap-3">
          <Labeled label="Symbol">
            <input className={fieldClass} value={f.symbol} maxLength={6} onChange={(e) => setF({ ...f, symbol: e.target.value })} required />
          </Labeled>
          <Labeled label="Decimals">
            <select className={fieldClass} value={f.decimals} disabled={currency.in_use} onChange={(e) => setF({ ...f, decimals: e.target.value })}>
              {[0, 1, 2, 3].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </Labeled>
        </div>
        {currency.in_use && <p className="text-sm text-ink-500">Records use this currency, so its decimals stay as they are.</p>}
        {error && (
          <p role="alert" className="text-sm text-danger-text">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={busy}>
            Save
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function RatesDialog({ currency, today, canChange, onClose }: { currency: Currency; today: string; canChange: boolean; onClose: () => void }) {
  const [rates, setRates] = useState<Rate[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [f, setF] = useState({ rate: '', rate_date: today });
  const [notice, setNotice] = useState('');
  const [busy, once] = useOnce();
  const load = useCallback(async () => {
    try {
      setRates((await api<{ rates: Rate[] }>(`/currencies/${currency.code}/rates`)).rates);
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, [currency.code]);
  useEffect(() => {
    // Loading the rates when the dialog opens is what this effect is for.
    void load();
  }, [load]);
  const add = (e: React.FormEvent) => {
    e.preventDefault();
    void once(async () => {
      setNotice('');
      try {
        setRates((await api<{ rates: Rate[] }>(`/currencies/${currency.code}/rates`, { method: 'POST', body: { rate: f.rate.replace(/,/g, ''), rate_date: f.rate_date } })).rates);
        setF({ ...f, rate: '' });
        setNotice('Rate saved. Deals won before this date keep their old rate.');
      } catch (err) {
        setNotice(err instanceof Error ? err.message : 'Could not save');
      }
    });
  };
  const remove = async (d: string) => {
    try {
      setRates((await api<{ rates: Rate[] }>(`/currencies/${currency.code}/rates/${d}`, { method: 'DELETE' })).rates);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not remove');
    }
  };
  return (
    <Modal title={`${currency.code} rates`} onClose={onClose}>
      <p className="text-sm text-ink-500">Each rate applies from its date until the next one. A deal counts at the rate of the day it was won.</p>
      {canChange && (
        <form onSubmit={add} className="flex flex-wrap items-end gap-2">
          <Labeled label={`₹ for 1 ${currency.code}`}>
            <input className={`${fieldClass} w-32`} inputMode="decimal" value={f.rate} onChange={(e) => setF({ ...f, rate: e.target.value })} required />
          </Labeled>
          <Labeled label="From">
            <input type="date" className={fieldClass} value={f.rate_date} max={today} onChange={(e) => setF({ ...f, rate_date: e.target.value })} />
          </Labeled>
          <Button type="submit" variant="primary" loading={busy}>
            Save rate
          </Button>
        </form>
      )}
      {notice && (
        <p role="status" className="text-sm">
          {notice}
        </p>
      )}
      {error ? (
        <ErrorState error={error} onRetry={() => void load()} what="rates" />
      ) : rates === null ? (
        <Skeleton className="h-24 w-full" />
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {rates.map((r) => (
            <li key={r.rate_date} className="flex items-center justify-between gap-2 p-2 text-sm">
              <span>
                <span className="font-medium">{formatDay(r.rate_date)}</span> · {rateText({ code: currency.code, rate: r.rate })}
              </span>
              {canChange && rates.length > 1 && (
                <Button size="sm" onClick={() => void remove(r.rate_date)}>
                  Remove
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
