'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, StatusChip, Tabs } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { downloadText, parseCsv, rowsToObjects, toCsv, waNumber } from '@/lib/csv';
import { activePeople, formatDate, personById, type Person } from '@/lib/tasks';
import { ErrorState, NewTaskDialog, PersonAvatar, StateBox } from '../tasks/task-ui';

export interface Lead {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  source: string | null;
  status: LeadStatus;
  gstin: string | null;
  owner_id: string | null;
  assigned_rule: string | null;
  notes: string | null;
  created_at: string;
  updated_at?: string;
  duplicates?: Lead[];
}
type LeadStatus = 'new' | 'contacted' | 'qualified' | 'unqualified' | 'converted';
type Tab = 'all' | 'my' | 'unassigned' | 'qualified' | 'duplicates';

const STATUSES: LeadStatus[] = ['new', 'contacted', 'qualified', 'unqualified', 'converted'];
const STATUS_LABEL: Record<LeadStatus, string> = {
  new: 'New',
  contacted: 'Contacted',
  qualified: 'Qualified',
  unqualified: 'Not a fit',
  converted: 'Converted',
};
const STATUS_TONE: Record<LeadStatus, 'info' | 'warning' | 'success' | 'neutral' | 'ai'> = {
  new: 'info',
  contacted: 'warning',
  qualified: 'success',
  unqualified: 'neutral',
  converted: 'ai',
};
const PAGE = 25;
const field = 'h-9 rounded-md border border-line bg-surface px-3 text-base focus-visible:outline-none focus-visible:ring';

/** Keys that make two leads the same person (CRM-01: phone normalised to +91, email, GSTIN). */
function dupKeys(l: Lead): string[] {
  const keys: string[] = [];
  const d = (l.phone ?? '').replace(/\D/g, '');
  const p = d.length === 11 && d.startsWith('0') ? d.slice(1) : d.length === 12 && d.startsWith('91') ? d.slice(2) : d;
  if (p.length === 10) keys.push(`p:${p}`);
  if (l.email) keys.push(`e:${l.email.trim().toLowerCase()}`);
  if (l.gstin) keys.push(`g:${l.gstin}`);
  return keys;
}

/** Leads (CRM-01, CRM-03, CRM-04, CRM-05). */
export function LeadsView() {
  const [leads, setLeads] = useState<Lead[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [me, setMe] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [tab, setTab] = useState<Tab>('all');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('any');
  const [source, setSource] = useState('any');
  const [owner, setOwner] = useState('any');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulk, setBulk] = useState<'assign' | 'status' | 'delete' | null>(null);
  const [bulkValue, setBulkValue] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [formsOpen, setFormsOpen] = useState(false);
  const [now] = useState(() => Date.now());

  const load = useCallback(async () => {
    try {
      const d = await api<{ leads: Lead[]; total: number }>('/leads');
      setLeads(d.leads);
      setError(null);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // Loading data from the API when the page opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    api<{ people: Person[]; me: string }>('/people')
      .then((d) => {
        setPeople(d.people);
        setMe(d.me);
      })
      .catch(() => {});
  }, [load]);

  const dupIds = useMemo(() => {
    const byKey = new Map<string, string[]>();
    for (const l of leads) for (const k of dupKeys(l)) byKey.set(k, [...(byKey.get(k) ?? []), l.id]);
    const ids = new Set<string>();
    for (const list of byKey.values()) if (list.length > 1) list.forEach((id) => ids.add(id));
    return ids;
  }, [leads]);

  const inTab = useCallback(
    (l: Lead, t: Tab) =>
      t === 'all' ? true : t === 'my' ? l.owner_id === me : t === 'unassigned' ? !l.owner_id : t === 'qualified' ? l.status === 'qualified' : dupIds.has(l.id),
    [me, dupIds],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const fromMs = from ? new Date(`${from}T00:00:00+05:30`).getTime() : null;
    const toMs = to ? new Date(`${to}T23:59:59+05:30`).getTime() : null;
    return leads.filter((l) => {
      if (!inTab(l, tab)) return false;
      if (q && !`${l.name} ${l.email ?? ''} ${l.phone ?? ''} ${l.gstin ?? ''}`.toLowerCase().includes(q)) return false;
      if (status !== 'any' && l.status !== status) return false;
      if (source !== 'any' && (l.source ?? '') !== source) return false;
      if (owner === 'none' && l.owner_id) return false;
      if (owner !== 'any' && owner !== 'none' && l.owner_id !== owner) return false;
      const t = new Date(l.created_at).getTime();
      if (fromMs !== null && t < fromMs) return false;
      if (toMs !== null && t > toMs) return false;
      return true;
    });
  }, [leads, tab, search, status, source, owner, from, to, inTab]);

  const pages = Math.max(1, Math.ceil(filtered.length / PAGE));
  const safePage = Math.min(page, pages - 1);
  const shown = filtered.slice(safePage * PAGE, safePage * PAGE + PAGE);
  const sources = useMemo(() => [...new Set(leads.map((l) => l.source).filter(Boolean) as string[])].sort(), [leads]);
  const filtersOn = !!search.trim() || status !== 'any' || source !== 'any' || owner !== 'any' || !!from || !!to;
  const weekAgo = now - 7 * 86400000;
  const open = leads.find((l) => l.id === openId) ?? null;

  const resetFilters = () => {
    setSearch('');
    setStatus('any');
    setSource('any');
    setOwner('any');
    setFrom('');
    setTo('');
    setPage(0);
  };

  const runBulk = async () => {
    const ids = [...selected];
    try {
      const body =
        bulk === 'assign' ? { ids, action: 'assign', owner_id: bulkValue || null } : bulk === 'status' ? { ids, action: 'status', status: bulkValue } : { ids, action: 'delete' };
      const r = await api<{ updated: number }>('/leads/bulk', { method: 'POST', body });
      setNotice({ tone: 'ok', text: `${r.updated} lead${r.updated === 1 ? '' : 's'} ${bulk === 'delete' ? 'deleted' : 'updated'}.` });
      setSelected(new Set());
      setBulk(null);
      setBulkValue('');
    } catch (err) {
      setNotice({ tone: 'error', text: err instanceof Error ? err.message : 'Could not update the leads' });
    }
    await load();
  };

  const exportCsv = () => {
    downloadText(
      `leads-${new Date(now).toISOString().slice(0, 10)}.csv`,
      toCsv(
        ['Name', 'Email', 'Phone', 'Source', 'Status', 'GSTIN', 'Owner', 'Created'],
        filtered.map((l) => [l.name, l.email, l.phone, l.source, STATUS_LABEL[l.status] ?? l.status, l.gstin, personById(people, l.owner_id)?.name ?? '', formatDate(l.created_at)]),
      ),
    );
  };

  const tabs = (
    [
      ['all', 'All leads'],
      ['my', 'My leads'],
      ['unassigned', 'Unassigned'],
      ['qualified', 'Qualified'],
      ['duplicates', 'Duplicates'],
    ] as const
  ).map(([id, label]) => ({ id, label, count: leads.filter((l) => inTab(l, id)).length }));

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold">Leads</h1>
          <p className="text-base text-ink-500">
            {leads.length} leads · {leads.filter((l) => new Date(l.created_at).getTime() > weekAgo).length} new this week
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => setImportOpen(true)}>Import from Excel</Button>
          <Button onClick={exportCsv} disabled={filtered.length === 0}>
            Export
          </Button>
          <Button onClick={() => setFormsOpen(true)}>Lead forms</Button>
          <Link href="/settings/assignment" className="inline-flex h-9 items-center rounded-md border border-line bg-surface px-3 text-base font-medium hover:bg-surface-hover">
            Assignment rules
          </Link>
          <Button variant="primary" onClick={() => setNewOpen(true)}>
            New lead
          </Button>
        </div>
      </div>

      {notice && (
        <div role={notice.tone === 'ok' ? 'status' : 'alert'} className={cn('flex items-center justify-between rounded-lg border p-3 text-base', notice.tone === 'ok' ? 'border-success-line bg-success-subtle' : 'border-danger-line bg-danger-faint text-danger-strong')}>
          {notice.text}
          <button type="button" aria-label="Dismiss" onClick={() => setNotice(null)} className="px-2">
            ×
          </button>
        </div>
      )}

      <Tabs tabs={tabs} value={tab} onChange={(id) => { setTab(id as Tab); setPage(0); }} label="Lead views" idPrefix="leads" />

      <div className="flex flex-wrap items-center gap-2">
        <input type="search" aria-label="Search leads" placeholder="Search name, email, phone, GSTIN" value={search} onChange={(e) => { setSearch(e.target.value); setPage(0); }} className={cn(field, 'min-w-56 flex-1')} />
        <select aria-label="Status" className={field} value={status} onChange={(e) => { setStatus(e.target.value); setPage(0); }}>
          <option value="any">Status: any</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {STATUS_LABEL[s]}
            </option>
          ))}
        </select>
        <select aria-label="Source" className={field} value={source} onChange={(e) => { setSource(e.target.value); setPage(0); }}>
          <option value="any">Source: any</option>
          {sources.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <select aria-label="Owner" className={field} value={owner} onChange={(e) => { setOwner(e.target.value); setPage(0); }}>
          <option value="any">Owner: anyone</option>
          <option value="none">Unassigned</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <label className="flex items-center gap-1 text-sm text-ink-500">
          From
          <input type="date" className={field} value={from} onChange={(e) => { setFrom(e.target.value); setPage(0); }} />
        </label>
        <label className="flex items-center gap-1 text-sm text-ink-500">
          to
          <input type="date" className={field} value={to} onChange={(e) => { setTo(e.target.value); setPage(0); }} />
        </label>
        {filtersOn && (
          <Button size="sm" onClick={resetFilters}>
            Clear filters
          </Button>
        )}
      </div>

      {selected.size > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-ink p-2 text-sm text-white">
          <span className="px-2">{selected.size} selected</span>
          <Button size="sm" onClick={() => { setBulk('assign'); setBulkValue(me); }}>
            Assign to…
          </Button>
          <Button size="sm" onClick={() => { setBulk('status'); setBulkValue('contacted'); }}>
            Change status
          </Button>
          <Button size="sm" onClick={() => setBulk('delete')}>
            Delete
          </Button>
          <Button size="sm" onClick={() => setSelected(new Set())}>
            Clear selection
          </Button>
          {bulk && (
            <span className="flex flex-wrap items-center gap-2 rounded-md bg-surface p-1 text-ink">
              {bulk === 'assign' && (
                <select aria-label="Assign to" className={cn(field, 'h-8')} value={bulkValue} onChange={(e) => setBulkValue(e.target.value)}>
                  <option value="">Nobody (unassign)</option>
                  {activePeople(people).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              )}
              {bulk === 'status' && (
                <select aria-label="New status" className={cn(field, 'h-8')} value={bulkValue} onChange={(e) => setBulkValue(e.target.value)}>
                  {STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {STATUS_LABEL[s]}
                    </option>
                  ))}
                </select>
              )}
              {bulk === 'delete' && <span className="px-1 text-danger-text">Delete {selected.size} leads? This cannot be undone.</span>}
              <Button size="sm" variant={bulk === 'delete' ? 'danger' : 'primary'} onClick={() => void runBulk()}>
                {bulk === 'delete' ? 'Delete' : 'Apply'}
              </Button>
              <Button size="sm" onClick={() => setBulk(null)}>
                Cancel
              </Button>
            </span>
          )}
        </div>
      )}

      {loading ? (
        <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">
          Loading leads…
        </div>
      ) : error ? (
        <ErrorState error={error} what="leads" onRetry={() => void load()} />
      ) : leads.length === 0 ? (
        <StateBox
          title="No leads yet"
          action={
            <span className="flex flex-wrap justify-center gap-2">
              <Button variant="primary" onClick={() => setNewOpen(true)}>
                Add a lead
              </Button>
              <Button onClick={() => setImportOpen(true)}>Import from Excel</Button>
              <Button onClick={() => setFormsOpen(true)}>Make a web form</Button>
            </span>
          }
        >
          Add leads by hand, import a sheet, or put a form on your website so enquiries arrive here on their own.
        </StateBox>
      ) : filtered.length === 0 ? (
        <StateBox title="No leads match" action={filtersOn ? <Button onClick={resetFilters}>Clear filters</Button> : undefined}>
          {tab === 'duplicates' ? 'No two leads share a phone, email or GSTIN.' : 'Try another view, search or filter.'}
        </StateBox>
      ) : (
        <>
          <div className="overflow-x-auto rounded-lg border border-line bg-surface">
            <table className="w-full text-sm">
              <thead className="bg-surface-subtle text-ink-500">
                <tr>
                  <th className="w-10 p-3">
                    <input
                      type="checkbox"
                      aria-label="Select all leads in this list"
                      checked={filtered.length > 0 && filtered.every((l) => selected.has(l.id))}
                      onChange={(e) => setSelected(e.target.checked ? new Set(filtered.map((l) => l.id)) : new Set())}
                    />
                  </th>
                  <th className="p-3 text-left">Lead</th>
                  <th className="p-3 text-left">Phone</th>
                  <th className="p-3 text-left">Source</th>
                  <th className="p-3 text-left">Status</th>
                  <th className="p-3 text-left">Owner</th>
                  <th className="p-3 text-left">Created</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {shown.map((l) => {
                  const o = personById(people, l.owner_id);
                  return (
                    <tr key={l.id} className={cn('hover:bg-surface-hover', openId === l.id && 'bg-surface-subtle')}>
                      <td className="p-3">
                        <input
                          type="checkbox"
                          aria-label={`Select ${l.name}`}
                          checked={selected.has(l.id)}
                          onChange={() => {
                            const next = new Set(selected);
                            if (next.has(l.id)) next.delete(l.id);
                            else next.add(l.id);
                            setSelected(next);
                          }}
                        />
                      </td>
                      <td className="p-3">
                        <button type="button" onClick={() => setOpenId(l.id)} className="text-left font-medium text-ink hover:underline">
                          {l.name}
                        </button>
                        <p className="text-xs text-ink-500">
                          {l.email ?? ''}
                          {dupIds.has(l.id) && <span className="ml-1 rounded-sm bg-warning-subtle px-1 text-warning-strong">possible duplicate</span>}
                        </p>
                      </td>
                      <td className="whitespace-nowrap p-3 text-ink-700">{l.phone ?? '—'}</td>
                      <td className="p-3 text-ink-700">{l.source ?? '—'}</td>
                      <td className="p-3">
                        <StatusChip tone={STATUS_TONE[l.status] ?? 'neutral'}>{STATUS_LABEL[l.status] ?? l.status}</StatusChip>
                      </td>
                      <td className="whitespace-nowrap p-3">
                        {o ? (
                          <span className="flex items-center gap-2">
                            <PersonAvatar person={o} />
                            {o.name}
                          </span>
                        ) : (
                          <span className="text-ink-500">Unassigned</span>
                        )}
                      </td>
                      <td className="whitespace-nowrap p-3 text-ink-500">{formatDate(l.created_at)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="flex items-center justify-between text-sm">
            <p className="text-ink-500">
              {safePage * PAGE + 1}–{Math.min((safePage + 1) * PAGE, filtered.length)} of {filtered.length}
            </p>
            <div className="flex gap-2">
              <Button size="sm" disabled={safePage === 0} onClick={() => setPage(safePage - 1)}>
                Previous
              </Button>
              <Button size="sm" disabled={safePage >= pages - 1} onClick={() => setPage(safePage + 1)}>
                Next
              </Button>
            </div>
          </div>
        </>
      )}

      {open && (
        <LeadPanel
          key={open.id}
          lead={open}
          people={people}
          me={me}
          duplicates={leads.filter((l) => l.id !== open.id && dupKeys(l).some((k) => dupKeys(open).includes(k)))}
          onClose={() => setOpenId(null)}
          onChanged={(msg) => {
            if (msg) setNotice({ tone: 'ok', text: msg });
            void load();
          }}
          onOpen={setOpenId}
        />
      )}
      {newOpen && (
        <NewLeadDialog
          people={people}
          onClose={() => setNewOpen(false)}
          onCreated={(lead) => {
            setNewOpen(false);
            const dups = lead.duplicates?.length ?? 0;
            setNotice({
              tone: 'ok',
              text: `Lead added${lead.assigned_rule ? ` and given to ${personById(people, lead.owner_id)?.name ?? 'an owner'} by the rule “${lead.assigned_rule}”` : ''}.${dups ? ` It may be a duplicate of ${dups} other lead${dups === 1 ? '' : 's'}.` : ''}`,
            });
            void load().then(() => setOpenId(lead.id));
          }}
        />
      )}
      {importOpen && (
        <ImportDialog
          onClose={() => setImportOpen(false)}
          onDone={(msg) => {
            setImportOpen(false);
            setNotice({ tone: 'ok', text: msg });
            void load();
          }}
        />
      )}
      {formsOpen && <FormsDialog onClose={() => setFormsOpen(false)} />}
    </div>
  );
}

/** A simple modal built on <dialog>, opened on mount. */
function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (ref.current && !ref.current.open) ref.current.showModal();
  }, []);
  return (
    <dialog ref={ref} onClose={onClose} aria-label={title} className={cn('m-auto w-full rounded-lg border border-line bg-surface p-0 text-ink backdrop:bg-ink/40', wide ? 'max-w-2xl' : 'max-w-lg')}>
      <div className="flex items-center justify-between border-b border-line px-5 py-3">
        <h2 className="text-lg font-semibold">{title}</h2>
        <Button size="sm" onClick={onClose}>
          Close
        </Button>
      </div>
      <div className="flex max-h-[75vh] flex-col gap-3 overflow-y-auto px-5 py-4">{children}</div>
    </dialog>
  );
}

function NewLeadDialog({ people, onClose, onCreated }: { people: Person[]; onClose: () => void; onCreated: (l: Lead) => void }) {
  const [form, setForm] = useState({ name: '', email: '', phone: '', source: 'Manual', gstin: '', owner_id: '', notes: '' });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setForm({ ...form, [k]: e.target.value });
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      onCreated(await api<Lead>('/leads', { method: 'POST', body: { ...form, owner_id: form.owner_id || undefined, gstin: form.gstin || undefined } }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add the lead');
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal title="New lead" onClose={onClose}>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <Labeled label="Name">
          <input autoFocus required className={cn(field, 'w-full')} value={form.name} onChange={set('name')} />
        </Labeled>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <Labeled label="Phone">
            <input type="tel" className={cn(field, 'w-full')} value={form.phone} onChange={set('phone')} placeholder="98765 43210" />
          </Labeled>
          <Labeled label="Email">
            <input type="email" className={cn(field, 'w-full')} value={form.email} onChange={set('email')} />
          </Labeled>
          <Labeled label="Source">
            <input className={cn(field, 'w-full')} value={form.source} onChange={set('source')} list="lead-sources" />
            <datalist id="lead-sources">
              {['Manual', 'Website', 'WhatsApp', 'Referral', 'IndiaMART', 'Trade fair', 'Walk-in', 'Phone call'].map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
          </Labeled>
          <Labeled label="GSTIN (optional)">
            <input className={cn(field, 'w-full uppercase')} value={form.gstin} onChange={set('gstin')} maxLength={15} />
          </Labeled>
          <Labeled label="Owner">
            <select className={cn(field, 'w-full')} value={form.owner_id} onChange={set('owner_id')}>
              <option value="">Let the assignment rules decide</option>
              {activePeople(people).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </Labeled>
        </div>
        <Labeled label="Notes">
          <textarea className="min-h-16 w-full rounded-md border border-line bg-surface px-3 py-2 text-base" value={form.notes} onChange={set('notes')} />
        </Labeled>
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        <div className="flex justify-end">
          <Button type="submit" variant="primary" disabled={saving}>
            {saving ? 'Adding…' : 'Add lead'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function Labeled({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-sm font-medium text-ink-700">{label}</span>
      {children}
    </label>
  );
}

/** Lead details: edit, contact, convert (CRM-05), add a task, delete. */
function LeadPanel({
  lead,
  people,
  me,
  duplicates,
  onClose,
  onChanged,
  onOpen,
}: {
  lead: Lead;
  people: Person[];
  me: string;
  duplicates: Lead[];
  onClose: () => void;
  onChanged: (msg?: string) => void;
  onOpen: (id: string) => void;
}) {
  const [form, setForm] = useState({
    name: lead.name,
    email: lead.email ?? '',
    phone: lead.phone ?? '',
    source: lead.source ?? '',
    gstin: lead.gstin ?? '',
    status: lead.status,
    owner_id: lead.owner_id ?? '',
    notes: lead.notes ?? '',
  });
  const [error, setError] = useState('');
  const [converting, setConverting] = useState(false);
  const [conv, setConv] = useState({ company_name: '', create_deal: true, deal_name: `Deal with ${lead.name}`, value: '' });
  const [taskOpen, setTaskOpen] = useState(false);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setForm({ ...form, [k]: e.target.value });
  const wa = waNumber(lead.phone);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      await api(`/leads/${lead.id}`, { method: 'PUT', body: { ...form, owner_id: form.owner_id || null, gstin: form.gstin || null } });
      onChanged('Lead saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
    }
  };
  const convert = async () => {
    setError('');
    const rupees = Number(conv.value.replace(/[₹,\s]/g, '') || '0');
    if (!Number.isFinite(rupees) || rupees < 0) return setError('Enter the deal value in rupees');
    try {
      await api(`/leads/${lead.id}/convert`, {
        method: 'POST',
        body: { company_name: conv.company_name || undefined, create_deal: conv.create_deal, deal_name: conv.deal_name, deal_value_in_paise: Math.round(rupees * 100) },
      });
      onClose();
      onChanged(`${lead.name} is now a contact${conv.company_name ? ` at ${conv.company_name}` : ''}${conv.create_deal ? ' with a new deal on the Deals board' : ''}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not convert');
    }
  };

  return (
    <Modal title={lead.name} onClose={onClose} wide>
      <div className="flex flex-wrap gap-2">
        {wa ? (
          <>
            <a className="inline-flex h-9 items-center rounded-md border border-line px-3 text-base font-medium hover:bg-surface-hover" href={`https://wa.me/${wa}?text=${encodeURIComponent(`Hello ${lead.name.split(' ')[0]},`)}`} target="_blank" rel="noreferrer">
              WhatsApp
            </a>
            <a className="inline-flex h-9 items-center rounded-md border border-line px-3 text-base font-medium hover:bg-surface-hover" href={`tel:+${wa}`}>
              Call
            </a>
          </>
        ) : (
          <span className="text-sm text-ink-500">Add a phone number to call or WhatsApp.</span>
        )}
        {lead.email && (
          <a className="inline-flex h-9 items-center rounded-md border border-line px-3 text-base font-medium hover:bg-surface-hover" href={`mailto:${lead.email}`}>
            Email
          </a>
        )}
        <Button onClick={() => setTaskOpen(true)}>Add task</Button>
        {lead.status !== 'converted' && (
          <Button variant="primary" onClick={() => setConverting((c) => !c)}>
            Convert
          </Button>
        )}
      </div>

      {lead.assigned_rule && (
        <p className="text-sm text-ink-500">
          Given to {personById(people, lead.owner_id)?.name ?? 'its owner'} by the rule “{lead.assigned_rule}”.
        </p>
      )}
      {duplicates.length > 0 && (
        <div className="rounded-md border border-warning-line bg-warning-faint p-3 text-sm">
          <p className="font-medium text-warning-strong">Possible duplicate of:</p>
          <ul>
            {duplicates.map((d) => (
              <li key={d.id}>
                <button type="button" className="text-primary hover:underline" onClick={() => onOpen(d.id)}>
                  {d.name}
                </button>{' '}
                · {d.phone ?? d.email ?? d.gstin} · {formatDate(d.created_at)}
              </li>
            ))}
          </ul>
        </div>
      )}

      {converting && (
        <section className="flex flex-col gap-2 rounded-md border border-line bg-surface-subtle p-3" aria-label="Convert lead">
          <p className="text-base font-medium">Turn this lead into a contact, a company and a deal in one step</p>
          <Labeled label="Company name (leave empty for none)">
            <input className={cn(field, 'w-full')} value={conv.company_name} onChange={(e) => setConv({ ...conv, company_name: e.target.value })} />
          </Labeled>
          <label className="flex items-center gap-2 text-base">
            <input type="checkbox" checked={conv.create_deal} onChange={(e) => setConv({ ...conv, create_deal: e.target.checked })} />
            Also create a deal
          </label>
          {conv.create_deal && (
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
              <Labeled label="Deal name">
                <input className={cn(field, 'w-full')} value={conv.deal_name} onChange={(e) => setConv({ ...conv, deal_name: e.target.value })} />
              </Labeled>
              <Labeled label="Deal value (₹)">
                <input inputMode="decimal" className={cn(field, 'w-full')} value={conv.value} onChange={(e) => setConv({ ...conv, value: e.target.value })} placeholder="1,50,000" />
              </Labeled>
            </div>
          )}
          <div>
            <Button variant="primary" onClick={() => void convert()}>
              Convert lead
            </Button>
          </div>
        </section>
      )}

      <form onSubmit={save} className="flex flex-col gap-3">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <Labeled label="Name">
            <input required className={cn(field, 'w-full')} value={form.name} onChange={set('name')} />
          </Labeled>
          <Labeled label="Status">
            <select className={cn(field, 'w-full')} value={form.status} onChange={set('status')}>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABEL[s]}
                </option>
              ))}
            </select>
          </Labeled>
          <Labeled label="Phone">
            <input type="tel" className={cn(field, 'w-full')} value={form.phone} onChange={set('phone')} />
          </Labeled>
          <Labeled label="Email">
            <input type="email" className={cn(field, 'w-full')} value={form.email} onChange={set('email')} />
          </Labeled>
          <Labeled label="Source">
            <input className={cn(field, 'w-full')} value={form.source} onChange={set('source')} />
          </Labeled>
          <Labeled label="GSTIN">
            <input className={cn(field, 'w-full uppercase')} value={form.gstin} onChange={set('gstin')} maxLength={15} />
          </Labeled>
          <Labeled label="Owner">
            <select className={cn(field, 'w-full')} value={form.owner_id} onChange={set('owner_id')}>
              <option value="">Unassigned</option>
              {people.filter((p) => p.status !== 'deactivated' || p.id === lead.owner_id).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.id === me ? `${p.name} (me)` : p.name}
                </option>
              ))}
            </select>
          </Labeled>
          <Labeled label="Created">
            <span className="h-9 py-2 text-base text-ink-500">{formatDate(lead.created_at)}</span>
          </Labeled>
        </div>
        <Labeled label="Notes">
          <textarea className="min-h-20 w-full rounded-md border border-line bg-surface px-3 py-2 text-base" value={form.notes} onChange={set('notes')} />
        </Labeled>
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        <div className="flex justify-between">
          <Button
            type="button"
            variant="danger"
            onClick={() => {
              if (confirm(`Delete ${lead.name}? This cannot be undone.`)) {
                void api(`/leads/${lead.id}`, { method: 'DELETE' }).then(() => {
                  onClose();
                  onChanged('Lead deleted.');
                });
              }
            }}
          >
            Delete lead
          </Button>
          <Button type="submit" variant="primary">
            Save
          </Button>
        </div>
      </form>

      {taskOpen && (
        <LeadTaskDialog lead={lead} people={people} me={me} onClose={() => setTaskOpen(false)} onCreated={() => onChanged('Task added. Find it in My tasks.')} />
      )}
    </Modal>
  );
}

/** A follow-up task linked to the lead (TSK-01 "links to records"). */
function LeadTaskDialog({ lead, people, me, onClose, onCreated }: { lead: Lead; people: Person[]; me: string; onClose: () => void; onCreated: () => void }) {
  const [defaults] = useState(() => ({
    title: `Follow up with ${lead.name}`,
    responsible_id: lead.owner_id ?? me,
    related_type: 'lead',
    related_id: lead.id,
  }));
  return <NewTaskDialog open onClose={onClose} onCreated={onCreated} people={people} me={me} projects={[]} defaults={defaults} />;
}

/** Import leads from an Excel sheet saved as CSV (CRM-01). */
function ImportDialog({ onClose, onDone }: { onClose: () => void; onDone: (msg: string) => void }) {
  const [rows, setRows] = useState<Record<string, string>[] | null>(null);
  const [fileName, setFileName] = useState('');
  const [missing, setMissing] = useState<string[]>([]);
  const [allowDuplicates, setAllowDuplicates] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ created: number; duplicates: { row: number; name: string }[]; errors: { row: number; message: string }[] } | null>(null);
  const [busy, setBusy] = useState(false);

  const read = async (file: File) => {
    setError('');
    setResult(null);
    setFileName(file.name);
    if (/\.xlsx?$/i.test(file.name)) {
      setRows(null);
      return setError('Please save the sheet as CSV first: in Excel choose File → Save As → CSV UTF-8, then pick that file.');
    }
    const text = await file.text();
    const { objects, missing } = rowsToObjects(parseCsv(text), {
      name: ['name', 'full name', 'lead name', 'customer', 'contact name'],
      phone: ['phone', 'mobile', 'phone number', 'mobile number', 'whatsapp', 'contact number'],
      email: ['email', 'email address', 'e-mail'],
      source: ['source', 'lead source'],
      gstin: ['gstin', 'gst', 'gst number', 'gstin number'],
    });
    if (missing.includes('name')) {
      setRows(null);
      return setError('The first row must have a "Name" column. Download the template to see the layout.');
    }
    setMissing(missing.filter((m) => m !== 'name'));
    setRows(objects);
  };

  const upload = async () => {
    if (!rows) return;
    setBusy(true);
    setError('');
    try {
      const r = await api<NonNullable<typeof result>>('/leads/import', { method: 'POST', body: { rows, allowDuplicates } });
      setResult(r);
      if (r.duplicates.length === 0 && r.errors.length === 0) onDone(`${r.created} leads imported.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Import leads from Excel" onClose={onClose}>
      <p className="text-base text-ink-700">
        Use a sheet with the columns Name, Phone, Email, Source and GSTIN. Save it as <span className="font-medium">CSV</span> from Excel or Google Sheets. Up to 5,000 rows at a time.
      </p>
      <div>
        <Button size="sm" onClick={() => downloadText('leads-template.csv', toCsv(['Name', 'Phone', 'Email', 'Source', 'GSTIN'], [['Asha Rao', '98765 43210', 'asha@example.in', 'Trade fair', '']]))}>
          Download template
        </Button>
      </div>
      <input type="file" accept=".csv,text/csv,.xlsx,.xls" aria-label="Choose a CSV file" onChange={(e) => e.target.files?.[0] && void read(e.target.files[0])} />
      {rows && (
        <div className="rounded-md border border-line bg-surface-subtle p-3 text-base">
          <p>
            <span className="font-medium">{fileName}</span>: {rows.length} rows ready.
            {missing.length > 0 && ` No ${missing.join(', ')} column — those will be empty.`}
          </p>
          <p className="text-sm text-ink-500">First row: {Object.values(rows[0] ?? {}).filter(Boolean).join(' · ')}</p>
          <label className="mt-2 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={allowDuplicates} onChange={(e) => setAllowDuplicates(e.target.checked)} />
            Import rows even if a lead with the same phone, email or GSTIN exists
          </label>
        </div>
      )}
      {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
      {result && (
        <div role="status" className="rounded-md border border-line p-3 text-base">
          <p className="font-medium">{result.created} leads imported.</p>
          {result.duplicates.length > 0 && (
            <p className="text-sm text-ink-700">
              Skipped {result.duplicates.length} duplicate{result.duplicates.length === 1 ? '' : 's'} ({result.duplicates.length === 1 ? 'row' : 'rows'} {result.duplicates.slice(0, 10).map((d) => d.row).join(', ')}
              {result.duplicates.length > 10 ? '…' : ''}).
            </p>
          )}
          {result.errors.length > 0 && (
            <p className="text-sm text-danger-text">
              {result.errors.length} row{result.errors.length === 1 ? '' : 's'} had problems: {result.errors.slice(0, 5).map((e) => `row ${e.row}: ${e.message}`).join('; ')}
            </p>
          )}
          <Button size="sm" className="mt-2" onClick={() => onDone(`${result.created} leads imported.`)}>
            Done
          </Button>
        </div>
      )}
      {!result && (
        <div className="flex justify-end">
          <Button variant="primary" disabled={!rows || busy} onClick={() => void upload()}>
            {busy ? 'Importing…' : `Import ${rows?.length ?? ''} leads`}
          </Button>
        </div>
      )}
    </Modal>
  );
}

interface LeadForm {
  id: string;
  key: string;
  name: string;
  thank_you: string | null;
  is_active: boolean;
  submissions: number;
}

/** Web forms that put website enquiries straight into Leads (CRM-01). */
function FormsDialog({ onClose }: { onClose: () => void }) {
  const [forms, setForms] = useState<LeadForm[] | null>(null);
  const [name, setName] = useState('Website enquiry');
  const [error, setError] = useState('');
  const [origin] = useState(() => (typeof window === 'undefined' ? '' : window.location.origin));
  const load = useCallback(async () => {
    try {
      setForms((await api<{ forms: LeadForm[] }>('/lead-forms')).forms);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load forms');
    }
  }, []);
  useEffect(() => {
    // Loading data from the API when the dialog opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);
  const act = async (fn: () => Promise<unknown>) => {
    setError('');
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    }
    await load();
  };
  return (
    <Modal title="Lead forms" onClose={onClose} wide>
      <p className="text-base text-ink-700">Share a form link or put it on your website. Every submission becomes a lead here, and the assignment rules give it an owner.</p>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void act(() => api('/lead-forms', { method: 'POST', body: { name } }));
        }}
      >
        <Labeled label="Form name">
          <input className={cn(field, 'w-64')} value={name} onChange={(e) => setName(e.target.value)} required />
        </Labeled>
        <Button type="submit" variant="primary">
          Create form
        </Button>
      </form>
      {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
      {forms === null ? (
        <p role="status" className="text-ink-500">Loading…</p>
      ) : forms.length === 0 ? (
        <p className="text-ink-500">No forms yet.</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {forms.map((f) => {
            const url = `${origin}/f/${f.key}`;
            const embed = `<iframe src="${url}" width="100%" height="520" style="border:0"></iframe>`;
            return (
              <li key={f.id} className="flex flex-col gap-2 rounded-md border border-line p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-medium">
                    {f.name} <span className="text-sm font-normal text-ink-500">· {f.submissions} submission{f.submissions === 1 ? '' : 's'}</span>
                  </p>
                  <span className="flex gap-2">
                    <StatusChip tone={f.is_active ? 'success' : 'neutral'}>{f.is_active ? 'Live' : 'Off'}</StatusChip>
                    <Button size="sm" onClick={() => void act(() => api(`/lead-forms/${f.id}`, { method: 'PUT', body: { is_active: !f.is_active } }))}>
                      {f.is_active ? 'Turn off' : 'Turn on'}
                    </Button>
                    <Button size="sm" onClick={() => confirm(`Delete the form “${f.name}”? Its link stops working.`) && void act(() => api(`/lead-forms/${f.id}`, { method: 'DELETE' }))}>
                      Delete
                    </Button>
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  <input readOnly aria-label="Form link" value={url} className={cn(field, 'min-w-0 flex-1 text-sm')} onFocus={(e) => e.target.select()} />
                  <Button size="sm" onClick={() => void navigator.clipboard?.writeText(url)}>
                    Copy link
                  </Button>
                  <a className="inline-flex h-8 items-center rounded-md border border-line px-3 text-sm font-medium hover:bg-surface-hover" href={url} target="_blank" rel="noreferrer">
                    Open
                  </a>
                  <Button size="sm" onClick={() => void navigator.clipboard?.writeText(embed)}>
                    Copy website code
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Modal>
  );
}
