'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Labeled, StatusChip, fieldBase, fieldClass, confirmAction } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { waNumber } from '@/lib/csv';
import { CompanySelect, type CompanyChoice } from '@/components/crm/CompanySelect';
import { ContactList, contactsOfCompany, joinContacts } from '@/components/crm/ContactList';
import type { ContactChoice } from '@/components/crm/ContactSelect';
import { StageDot, stageTone } from '@/components/crm/StageColor';
import { finalStages, formatDay, stageNameOf, REPEAT_LABEL, REQUIRABLE, rupees, type Deal, type Pipeline, type Stage } from '@/lib/deals';
import { activePeople, formatDateTime, personById, STATUS_LABEL, timeAgo, type Person, type TaskStatus } from '@/lib/tasks';
import { Boxes } from '@/components/crm/Boxes';
import { ListSelect } from '@/components/crm/ListSelect';
import { Activities } from '@/components/crm/Activities';
import { ProductLines } from '@/components/crm/ProductLines';
import { RecurringPanel } from '@/components/crm/RecurringPanel';
import { DocumentsPanel } from '@/components/crm/DocumentsPanel';
import { LinkedItems } from '@/components/crm/LinkedItems';
import { Observers } from '@/components/crm/Observers';
import { AutomationPanel } from '@/components/crm/AutomationPanel';
import { WorkflowPanel } from '@/components/crm/WorkflowPanel';
import { CallLog } from '@/components/crm/CallLog';
import { can, useAccess } from '@/lib/access';
import { amountText, currencyOf, ensureCurrencies, money, parseAmount, useCurrencies } from '@/lib/currencies';
import { useCustomFieldNodes } from '@/components/crm/CustomFieldInputs';
import { LayoutFields } from '@/components/crm/LayoutFields';
import { useCustomFields } from '@/lib/custom-fields';
import { ErrorState, NewTaskDialog } from '../../tasks/task-ui';
import { DealMenu } from './deal-menu';

interface Timeline {
  deal: Deal;
  /** The deal this one was copied from by automation, when this person may see it. */
  copied_from: { id: string; name: string } | null;
  activities: { id: string; activity_type: string; old_value: string | null; new_value: string | null; body: string | null; user_id: string | null; created_at: string; old_stage: string | null; new_stage: string | null }[];
  tasks: { id: string; number: number; title: string; status: TaskStatus; responsible_id: string; deadline: string | null; created_at: string }[];
  invoices: { id: string; invoice_number: string; invoice_type: string; status: string; total_in_paise: number; payment_status: string; created_at: string }[];
}

const LOG_TYPES = [
  ['note', 'Note'],
  ['call', 'Call'],
  ['meeting', 'Meeting'],
  ['email', 'Email'],
  ['whatsapp', 'WhatsApp'],
] as const;

const idsOf = (list: ContactChoice[]) => list.map((c) => c.id).join();

/** Deal page (CRM-07): details, stage, won/lost, and one timeline, newest first. */
export function DealPage({ id }: { id: string }) {
  const router = useRouter();
  const access = useAccess();
  const currencies = useCurrencies();
  const [data, setData] = useState<Timeline | null>(null);
  const [pipeline, setPipeline] = useState<(Pipeline & { stages: Stage[] }) | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [contacts, setContacts] = useState<ContactChoice[]>([]);
  const [company, setCompany] = useState<CompanyChoice | null>(null);
  const [me, setMe] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const [logType, setLogType] = useState<string>('note');
  const [logText, setLogText] = useState('');
  const [taskOpen, setTaskOpen] = useState(false);
  /** The lost stage being asked about ("lost" is the main one), or null. */
  const [losing, setLosing] = useState<string | null>(null);
  const [lostReason, setLostReason] = useState('');
  const [form, setForm] = useState<Record<string, string>>({});
  const [custom, setCustom] = useState<Record<string, unknown>>({});
  const [now] = useState(() => Date.now());
  const logging = useRef(false);

  // What the form was filled with last. What the person typed since then stays when something else on the page reloads the deal.
  const filled = useRef<{ form: Record<string, string>; custom: Record<string, unknown>; contacts: ContactChoice[]; company: CompanyChoice | null }>({ form: {}, custom: {}, contacts: [], company: null });
  /** `saved`: the form itself was saved, so it shows what the server kept. */
  const load = useCallback(async (saved = false) => {
    try {
      const t = await api<Timeline>(`/deals/${id}/timeline`);
      const cl = await ensureCurrencies().catch(() => null);
      setData(t);
      const was = filled.current;
      const form = {
        name: t.deal.name,
        value: amountText(t.deal.value, currencyOf(cl, t.deal.currency).decimals),
        currency: t.deal.currency ?? 'INR',
        expected_close_date: t.deal.expected_close_date ?? '',
        owner_id: t.deal.owner_id ?? '',
        start_date: t.deal.start_date ?? '',
        source: t.deal.source ?? '',
        deal_type: t.deal.deal_type ?? '',
        win_probability: String(t.deal.win_probability ?? 0),
        description: t.deal.description ?? '',
      };
      const custom = (t.deal.custom ?? {}) as Record<string, unknown>;
      const contacts = [
        ...(t.deal.contact_id ? [{ id: t.deal.contact_id, name: t.deal.contact_name ?? 'A contact you cannot see' }] : []),
        ...(t.deal.extra_contacts ?? []).map((c) => ({ id: c.id, name: c.name })),
      ];
      const company = t.deal.company_id ? { id: t.deal.company_id, name: t.deal.company_name ?? 'A company you cannot see' } : null;
      filled.current = { form, custom, contacts, company };
      setContacts((now) => (saved || idsOf(now) === idsOf(was.contacts) ? contacts : now));
      setCompany((now) => (saved || now?.id === was.company?.id ? company : now));
      setForm((now) => (saved ? form : Object.fromEntries(Object.entries(form).map(([k, v]) => [k, k in was.form && now[k] !== was.form[k] ? now[k] : v]))));
      setCustom((now) => (saved ? custom : { ...custom, ...Object.fromEntries(Object.entries(now).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(was.custom[k]))) }));
      setPipeline(await api<Pipeline & { stages: Stage[] }>(`/deals/pipelines/${t.deal.pipeline_id}`));
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, [id]);

  const loadChoices = useCallback(() => {
    api<{ people: Person[]; me: string }>('/people').then((d) => { setPeople(d.people); setMe(d.me); }).catch(() => {});
  }, []);
  useEffect(() => {
    // Loading data from the API when the page opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    loadChoices();
  }, [load, loadChoices]);

  const update = async (body: Record<string, unknown>, ok?: string, fromForm = false) => {
    let saved = false;
    try {
      await api(`/deals/${id}`, { method: 'PUT', body });
      setNotice(ok ?? '');
      saved = fromForm;
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not save');
    }
    await load(saved);
  };

  /** Choosing a company brings its contacts along (CRM-06); any of them can be taken off before saving. */
  const addPeople = async (companyId: string) => {
    const at = await contactsOfCompany(companyId).catch(() => []);
    if (at.length) setContacts((now) => joinContacts(now, at));
  };

  const cust = useCustomFieldNodes('deal', custom, setCustom, data?.deal.stage_id);
  const fields = useCustomFields('deal');

  if (error) return <div className="mx-auto max-w-design"><ErrorState error={error} what="deal" onRetry={() => { void load(); loadChoices(); }} /></div>;
  if (!data || !pipeline) return <div role="status" className="mx-auto max-w-design rounded-lg border border-line bg-surface p-6 text-center text-ink-500">Loading deal…</div>;

  const { deal } = data;
  // What any stage of the pipeline requires cannot be hidden by a layout: the deal could never move there.
  const stageIds = pipeline.stages.map((s) => s.id);
  const mustShow = [
    ...cust.mustShow,
    ...pipeline.stages.flatMap((s) => s.required_fields ?? []).map((k) => (k === 'owner_id' ? 'owner' : k)),
    ...(fields ?? []).filter((f) => f.required_stages.some((s) => stageIds.includes(s))).map((f) => f.code),
  ];
  const name = (uid: string | null) => personById(people, uid)?.name ?? 'Someone';
  const finals = finalStages(pipeline);
  const finalId = deal.status === 'open' ? null : deal.status === 'won' ? 'won' : (deal.lost_stage_id ?? 'lost');
  const stageIndex = pipeline.stages.findIndex((s) => s.id === deal.stage_id);
  const wa = waNumber(deal.contact_phone);
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setForm({ ...form, [k]: e.target.value });

  // One timeline: activities, tasks and quotes/invoices, newest first.
  type Entry = { key: string; at: string; who: string | null; text: React.ReactNode; body?: string | null };
  const entries: Entry[] = [
    ...data.activities.map((a) => ({
      key: a.id,
      at: a.created_at,
      who: a.user_id,
      // An activity line is its own text; the others show their note under it.
      body: a.activity_type === 'activity' || a.activity_type === 'copied' ? null : a.body,
      text:
        a.activity_type === 'stage_change' ? `moved the deal from ${a.old_stage ?? '—'} to ${a.new_stage ?? '—'}`
        : a.activity_type === 'value_change' ? `changed the value from ${money(currencies, Number(a.old_value), deal.currency)} to ${money(currencies, Number(a.new_value), deal.currency)}`
        : a.activity_type === 'currency_change' ? `changed the currency from ${a.old_value ?? 'INR'} to ${a.new_value}`
        : a.activity_type === 'status_change' ? (a.new_value === 'won' ? 'marked the deal won 🎉' : a.new_value === 'lost' ? 'marked the deal lost' : 'reopened the deal')
        : a.activity_type === 'lost_stage' ? 'put it in the lost stage'
        : a.activity_type === 'owner_change' ? `gave the deal to ${name(a.new_value)}`
        : a.activity_type === 'close_date_change' ? `changed the close date to ${formatDay(a.new_value)}`
        : a.activity_type === 'probability_change' ? `set the win probability to ${a.new_value}%`
        : a.activity_type === 'start_date_change' ? `changed the start date to ${a.new_value ? formatDay(a.new_value) : 'none'}`
        : a.activity_type === 'contacts_change' ? 'changed the other contacts'
        : a.activity_type === 'contact_change' ? 'changed the contact'
        : a.activity_type === 'company_change' ? 'changed the company'
        : a.activity_type === 'renamed' ? `renamed the deal to “${a.new_value}”`
        : a.activity_type === 'created' ? 'created the deal'
        : a.activity_type === 'activity' ? (a.body ?? 'changed an activity')
        : a.activity_type === 'enquiry' ? `received a new enquiry${a.new_value ? ` from ${a.new_value}` : ''}`
        : a.activity_type === 'copied' ? (
          <>
            copied this deal from {data.copied_from ? <Link href={`/deals/${data.copied_from.id}`} className="text-primary hover:underline">{data.copied_from.name}</Link> : `“${a.new_value}”`}
          </>
        )
        : a.activity_type === 'fields_change' ? 'changed custom fields'
        : `logged a ${a.activity_type === 'whatsapp' ? 'WhatsApp message' : a.activity_type}`,
    })),
    ...data.tasks.map((t) => ({
      key: `t-${t.id}`,
      at: t.created_at,
      who: null,
      text: (
        <>
          Task <Link href={`/tasks/${t.id}`} className="text-primary hover:underline">{t.title}</Link> · {STATUS_LABEL[t.status]} · {name(t.responsible_id)}
        </>
      ),
    })),
    ...data.invoices.map((i) => ({
      key: `i-${i.id}`,
      at: i.created_at,
      who: null,
      text: (
        <>
          {i.invoice_type === 'quote' ? 'Quote' : 'Invoice'} <Link href={`/invoices?open=${i.id}`} className="text-primary hover:underline">{i.invoice_number}</Link> · {rupees(i.total_in_paise)} · {i.status}
          {i.invoice_type === 'invoice' ? ` · ${i.payment_status}` : ''}
        </>
      ),
    })),
  ].sort((a, b) => b.at.localeCompare(a.at));

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <nav className="text-sm text-ink-500">
        <Link href="/deals" className="text-primary underline">Deals</Link> / {pipeline.name}
      </nav>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-3xl font-semibold">
            {deal.name}
            {deal.status !== 'open' && <StatusChip tone={stageTone(finals.find((s) => s.id === finalId)?.color, deal.status === 'won' ? 'success' : 'neutral')}>{stageNameOf(deal, pipeline)}</StatusChip>}
            {deal.repeat_kind && <StatusChip tone="info">{REPEAT_LABEL[deal.repeat_kind]}</StatusChip>}
          </h1>
          <p className="text-base text-ink-500">
            {money(currencies, deal.value, deal.currency, deal.value_inr)} · {deal.win_probability}% · {deal.company_name ?? deal.contact_name ?? 'No contact'} · owner {name(deal.owner_id)}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {deal.status === 'open' ? (
            <>
              <Button onClick={() => setLosing('lost')}>Lost</Button>
              <Button variant="primary" onClick={() => void update({ status: 'won' }, 'Deal won!')}>Won</Button>
            </>
          ) : (
            <Button onClick={() => void update({ status: 'open' }, 'Deal reopened.')}>Reopen</Button>
          )}
          <DealMenu deal={deal} onNotice={setNotice} />
        </div>
      </div>
      {notice && <p role="status" className="rounded-lg border border-line bg-surface-subtle p-3 text-base">{notice}</p>}
      {losing && (
        <div className="flex flex-wrap items-end gap-2 rounded-lg border border-line bg-surface p-3">
          {finals.length > 2 && (
            <Labeled label="Lost stage">
              <select className={fieldBase} value={losing} onChange={(e) => setLosing(e.target.value)}>
                {finals.slice(1).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </Labeled>
          )}
          <Labeled label="Why was it lost?">
            <input className={cn(fieldBase, 'w-80')} value={lostReason} onChange={(e) => setLostReason(e.target.value)} placeholder="Price, timing, went with a competitor…" list="lost-reasons" />
            <datalist id="lost-reasons">
              {['Price too high', 'Went with a competitor', 'No budget', 'No response', 'Timing'].map((r) => <option key={r} value={r} />)}
            </datalist>
          </Labeled>
          <Button variant="danger" onClick={() => { setLosing(null); void update({ stage_id: losing, lost_reason: lostReason }, 'Deal marked lost.'); }}>Mark lost</Button>
          <Button onClick={() => setLosing(null)}>Cancel</Button>
        </div>
      )}

      {/* Stage bar: click a stage to move the deal there (required fields are checked). */}
      <ol className="flex overflow-x-auto rounded-lg border border-line bg-surface" aria-label="Stage">
        {pipeline.stages.map((s, i) => (
          <li key={s.id} className="min-w-32 flex-1">
            <button
              type="button"
              onClick={() => void update({ stage_id: s.id })}
              aria-current={deal.status === 'open' && s.id === deal.stage_id ? 'step' : undefined}
              title={s.required_fields?.length ? `Needs: ${s.required_fields.map((f) => REQUIRABLE[f] ?? f).join(', ')}` : undefined}
              className={cn('w-full px-3 py-2 text-sm font-medium', i <= stageIndex && deal.status === 'open' ? 'bg-ink text-white' : 'text-ink-700 hover:bg-surface-subtle', i > 0 && 'border-l border-line')}
            >
              {s.name}
            </button>
          </li>
        ))}
        {finals.map((s) => (
          <li key={s.id} className="min-w-32 flex-1">
            <button
              type="button"
              onClick={() => (s.id === finalId ? undefined : s.id === 'won' ? void update({ stage_id: 'won' }, 'Deal won!') : setLosing(s.id))}
              aria-current={s.id === finalId ? 'step' : undefined}
              className={cn('flex w-full items-center justify-center gap-2 border-l border-line px-3 py-2 text-sm font-medium', s.id === finalId ? 'bg-ink text-white' : 'text-ink-700 hover:bg-surface-subtle')}
            >
              <StageDot color={s.color ?? (s.id === 'won' ? 'success' : 'danger')} />
              {s.name}
            </button>
          </li>
        ))}
      </ol>

      <Observers key={id} kind="deal" id={id} people={people} canEdit={can(access, 'deal', 'edit')} onChanged={() => void load()} />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="flex flex-col gap-4 lg:col-span-2">
          <Boxes entity="deal" pipelineId={deal.pipeline_id} boxes={{
          activities: (
          <section className="rounded-lg border border-line bg-surface p-4">
            <Activities type="deal" id={id} people={people} canEdit={can(access, 'deal', 'edit')} onChanged={() => void load()} />
          </section>
          ),
          products: (
          <section className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-4">
            <h2 className="text-md font-semibold">Products</h2>
            <ProductLines key={deal.currency} kind="deals" id={id} version={deal.updated_at} onChanged={() => void load()} />
          </section>
          ),
          log: (
          <section className="rounded-lg border border-line bg-surface p-4" aria-label="Log activity">
            <div className="mb-2 flex flex-wrap gap-1">
              {LOG_TYPES.map(([t, label]) => (
                <button key={t} type="button" aria-pressed={logType === t} onClick={() => setLogType(t)} className={cn('rounded-full border px-3 py-1 text-sm', logType === t ? 'border-ink bg-ink text-white' : 'border-line')}>
                  {label}
                </button>
              ))}
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                // One save at a time: a double click must not log the note twice.
                if (!logText.trim() || logging.current) return;
                logging.current = true;
                try {
                  await api(`/deals/${id}/activities`, { method: 'POST', body: { type: logType, body: logText } });
                  setLogText('');
                  await load();
                } catch (err) {
                  setNotice(err instanceof Error ? err.message : 'Could not save');
                } finally {
                  logging.current = false;
                }
              }}
              className="flex flex-col gap-2"
            >
              <textarea aria-label="What happened?" className="min-h-20 rounded-md border border-line bg-surface px-3 py-2 text-base" value={logText} onChange={(e) => setLogText(e.target.value)} placeholder={logType === 'note' ? 'Write a note…' : `What was said on the ${logType}?`} />
              <div className="flex flex-wrap gap-2">
                <Button type="submit" variant="primary" size="sm">Save to timeline</Button>
                <Button type="button" size="sm" onClick={() => setTaskOpen(true)}>Add task</Button>
                <Link href={`/invoices?new=quote&deal=${deal.id}`} className="inline-flex h-8 items-center rounded-md border border-line px-3 text-sm font-medium hover:bg-surface-subtle">New quote</Link>
                <Link href={`/invoices?new=invoice&deal=${deal.id}`} className="inline-flex h-8 items-center rounded-md border border-line px-3 text-sm font-medium hover:bg-surface-subtle">New invoice</Link>
              </div>
            </form>
          </section>
          ),
          timeline: (
          <section className="rounded-lg border border-line bg-surface p-4" aria-labelledby="tl-h">
            <h2 id="tl-h" className="mb-2 text-md font-semibold">Timeline</h2>
            <ul className="flex flex-col gap-3">
              {entries.map((e) => (
                <li key={e.key} className="flex flex-col gap-1 border-l-2 border-line pl-3">
                  <p className="text-sm">
                    {e.who && <span className="font-medium">{name(e.who)} </span>}
                    {e.text}
                    <span className="text-ink-500" title={formatDateTime(e.at)}> · {timeAgo(e.at, now)}</span>
                  </p>
                  {e.body && <p className="whitespace-pre-wrap text-base text-ink-700">{e.body}</p>}
                </li>
              ))}
            </ul>
          </section>
          ),
          }} />
        </div>

        <aside aria-label="Deal details" className="flex flex-col gap-4">
          <form
            className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4"
            onSubmit={(e) => {
              e.preventDefault();
              const cur = currencyOf(currencies, form.currency);
              const value = parseAmount(form.value, cur.decimals);
              if (form.value && value === null) return setNotice(`Enter the value in ${cur.code === 'INR' ? 'rupees' : cur.code}`);
              // A new currency with the amount left as it was: the server converts the amount at today's rate (CRM-42).
              const currencyChanged = form.currency !== (deal.currency ?? 'INR');
              const sameAmount = form.value === amountText(deal.value, currencyOf(currencies, deal.currency).decimals);
              void update(
                {
                  name: form.name,
                  ...(currencyChanged ? { currency: form.currency } : {}),
                  ...(currencyChanged && sameAmount ? {} : { value }),
                  expected_close_date: form.expected_close_date || null,
                  owner_id: form.owner_id || null,
                  start_date: form.start_date || null,
                  // Only what was changed: a new main contact at another company moves the deal there, unless a company was chosen too.
                  ...(idsOf(contacts) !== idsOf(filled.current.contacts) ? { contact_ids: contacts.map((c) => c.id) } : {}),
                  ...(company?.id !== filled.current.company?.id ? { company_id: company?.id ?? null } : {}),
                  source: form.source,
                  deal_type: form.deal_type,
                  custom,
                  win_probability: Number(form.win_probability) || 0,
                  description: form.description,
                },
                'Deal saved.',
                true,
              );
            }}
          >
            <LayoutFields
              entity="deal"
              pipelineId={deal.pipeline_id}
              columns={1}
              customNodes={cust.nodes}
              mustShow={mustShow}
              nodes={{
                name: { node: <Labeled label="Deal name"><input className={fieldClass} value={form.name} onChange={set('name')} required /></Labeled> },
                value: {
                  node: (
                    <div className="flex gap-2">
                      <Labeled label={`Value (${currencyOf(currencies, form.currency).symbol})`}>
                        <input inputMode="decimal" className={fieldClass} value={form.value} onChange={set('value')} />
                      </Labeled>
                      {(currencies?.currencies.filter((c) => c.is_active || c.code === deal.currency).length ?? 0) > 1 && (
                        <Labeled label="Currency">
                          <select className={cn(fieldBase, 'w-24')} value={form.currency} onChange={set('currency')}>
                            {currencies!.currencies.filter((c) => c.is_active || c.code === deal.currency).map((c) => <option key={c.code} value={c.code}>{c.code}</option>)}
                          </select>
                        </Labeled>
                      )}
                    </div>
                  ),
                },
                win_probability: { node: <Labeled label="Win probability (%)"><input type="number" min={0} max={100} className={fieldClass} value={form.win_probability} onChange={set('win_probability')} /></Labeled> },
                start_date: { node: <Labeled label="Start date"><input type="date" className={fieldClass} value={form.start_date} onChange={set('start_date')} /></Labeled> },
                expected_close_date: { node: <Labeled label="Expected close date"><input type="date" className={fieldClass} value={form.expected_close_date} onChange={set('expected_close_date')} /></Labeled> },
                contact_id: {
                  node: (
                    <div role="group" aria-label="Contacts" className="flex flex-col gap-1">
                      <span className="text-sm font-medium text-ink-700">Contacts</span>
                      <ContactList links value={contacts} onChange={setContacts} />
                    </div>
                  ),
                },
                company_id: {
                  node: (
                    <div role="group" aria-label="Company" className="flex flex-col gap-1">
                      <span className="text-sm font-medium text-ink-700">Company</span>
                      <CompanySelect value={company} onChange={(v) => { setCompany(v); if (v) void addPeople(v.id); }} />
                    </div>
                  ),
                },
                source: { node: <Labeled label="Source"><ListSelect list="source" value={form.source} onChange={(v) => setForm({ ...form, source: v })} empty="Not set" className="w-full" /></Labeled> },
                deal_type: { node: <Labeled label="Deal type"><ListSelect list="deal_type" value={form.deal_type} onChange={(v) => setForm({ ...form, deal_type: v })} empty="Not set" className="w-full" /></Labeled> },
                owner: {
                  node: (
                    <Labeled label="Owner">
                      <select className={fieldClass} value={form.owner_id} onChange={set('owner_id')}>
                        <option value="">Nobody</option>
                        {people.filter((p) => p.status !== 'deactivated' || p.id === deal.owner_id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                      </select>
                    </Labeled>
                  ),
                },
                description: { node: <Labeled label="Description"><textarea className="min-h-16 rounded-md border border-line bg-surface px-3 py-2 text-base" value={form.description} onChange={set('description')} /></Labeled> },
              }}
            />
            <Button type="submit" variant="primary">Save</Button>
          </form>
          <Boxes entity="deal" pipelineId={deal.pipeline_id} boxes={{
          contact: (deal.contact_name || deal.company_name) && (
            <section className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-4" aria-label="Contact">
              {deal.contact_id && deal.contact_name && (
                <Link className="font-medium hover:underline" href={`/contacts?open=${deal.contact_id}`}>{deal.contact_name}</Link>
              )}
              {(deal.extra_contacts ?? []).map((c) => (
                <p key={c.id} className="text-base">
                  <Link className="hover:underline" href={`/contacts?open=${c.id}`}>{c.name}</Link>
                  {(c.phone || c.email) && <span className="text-sm text-ink-500"> · {c.phone ?? c.email}</span>}
                </p>
              ))}
              {deal.company_id && deal.company_name && (
                <Link className="text-sm text-ink-500 hover:underline" href={`/contacts?company=${deal.company_id}`}>
                  {deal.company_name}{deal.company_gstin ? ` · ${deal.company_gstin}` : ''}
                </Link>
              )}
              <div className="flex flex-wrap gap-2">
                {wa && <a className="inline-flex h-8 items-center rounded-md border border-line px-2 text-sm hover:bg-surface-subtle" href={`https://wa.me/${wa}`} target="_blank" rel="noreferrer">WhatsApp</a>}
                {wa && <a className="inline-flex h-8 items-center rounded-md border border-line px-2 text-sm hover:bg-surface-subtle" href={`tel:+${wa}`}>Call</a>}
                {deal.contact_email && <a className="inline-flex h-8 items-center rounded-md border border-line px-2 text-sm hover:bg-surface-subtle" href={`mailto:${deal.contact_email}`}>Email</a>}
              </div>
            </section>
          ),
          calls: <CallLog type="deal" id={id} people={people} canCall={deal.status === 'open'} onChanged={() => void load()} />,
          documents: <DocumentsPanel type="deal" id={id} onChanged={() => void load()} />,
          linked: <LinkedItems kind="deal" id={id} />,
          automation: <AutomationPanel type="deal" id={id} refreshKey={`${deal.stage_id}-${deal.status}-${deal.updated_at}`} />,
          workflows: <WorkflowPanel type="deal" id={id} refreshKey={`${deal.stage_id}-${deal.status}-${deal.updated_at}`} />,
          recurring: <RecurringPanel dealId={id} people={people} canChange={can(access, 'deal', 'add') && can(access, 'deal', 'edit')} refreshKey={deal.updated_at} onChanged={() => void load()} />,
          }} />
          {data.copied_from && (
            <Link className="self-start text-sm text-primary hover:underline" href={`/deals/${data.copied_from.id}`}>
              Copied from {data.copied_from.name}
            </Link>
          )}
          {deal.lead_id && (
            <Link className="self-start text-sm text-primary hover:underline" href={`/leads?open=${deal.lead_id}`}>
              Converted from a lead{deal.source ? ` (${deal.source})` : ''}
            </Link>
          )}
          <button
            type="button"
            className="self-start text-sm text-danger-text hover:underline"
            onClick={async () => {
              if (!(await confirmAction(`Delete the deal “${deal.name}”? It moves to the recycle bin for 30 days, with its timeline.`))) return;
              await api(`/deals/${id}`, { method: 'DELETE' });
              router.push('/deals');
            }}
          >
            Delete deal
          </button>
        </aside>
      </div>

      {taskOpen && (
        <NewTaskDialog
          open
          onClose={() => setTaskOpen(false)}
          onCreated={() => void load()}
          people={activePeople(people)}
          me={me}
          projects={[]}
          defaults={{ title: `Follow up: ${deal.name}`, responsible_id: deal.owner_id ?? me, related_type: 'deal', related_id: deal.id }}
        />
      )}
    </div>
  );
}
