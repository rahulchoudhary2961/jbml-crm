'use client';

import { useEffect, useRef, useState } from 'react';
import { CarriedFields } from '@/components/crm/CarriedFields';
import { CompanySelect, type CompanyChoice } from '@/components/crm/CompanySelect';
import { ContactList, contactsOfCompany, joinContacts } from '@/components/crm/ContactList';
import type { ContactChoice } from '@/components/crm/ContactSelect';
import { useCustomFieldNodes } from '@/components/crm/CustomFieldInputs';
import { LayoutFields } from '@/components/crm/LayoutFields';
import { ListSelect } from '@/components/crm/ListSelect';
import { Button, Labeled, Modal, fieldBase, fieldClass } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { currencyOf, parseAmount, useCurrencies } from '@/lib/currencies';
import { customPayload, isRequired, useCustomFields } from '@/lib/custom-fields';
import type { Deal, Pipeline, Stage } from '@/lib/deals';
import { useFormLayout } from '@/lib/form-layouts';
import { activePeople, type Person } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';

type FullPipeline = Pipeline & { stages: Stage[] };

/** What a deal made from a quote starts with (GET /deals/from-quote/:id). */
export interface QuoteStart {
  quote_id: string;
  quote_number: string;
  name: string;
  contact: ContactChoice | null;
  company: CompanyChoice | null;
  items: number;
  value: number;
}

/** A stage's required field, as the form names it. */
const formKey = (k: string) => (k === 'owner_id' ? 'owner' : k);

/**
 * New deal (CRM-06). Pipeline and stage come first, because they decide the rest: the fields follow the chosen pipeline's form layout
 * (ADM-13). Fields the stage requires always show, and so does everything already filled in when the layout changes. With `quote` the deal is made
 * from that quote: the form starts with its customer and amount, and its items come along when it is saved.
 */
export function NewDealDialog({ pipelines, first, people, quote, onClose, onCreated }: { pipelines: Pipeline[]; first: FullPipeline; people: Person[]; quote?: QuoteStart; onClose: () => void; onCreated: (d: Deal) => void }) {
  const [pipeline, setPipeline] = useState(first);
  const [pipelineId, setPipelineId] = useState(first.id);
  const [stageId, setStageId] = useState(first.stages[0]?.id ?? '');
  const [f, setF] = useState({ name: quote?.name ?? '', value: quote?.items ? String(quote.value / 100) : '', currency: 'INR', win_probability: '', start_date: '', expected_close_date: '', owner_id: '', source: '', deal_type: '', description: '' });
  const [contacts, setContacts] = useState<ContactChoice[]>(quote?.contact ? [quote.contact] : []);
  const [company, setCompany] = useState<CompanyChoice | null>(quote?.company ?? null);
  const [custom, setCustom] = useState<Record<string, unknown>>({});
  /** Fields the person has filled in or changed: a new arrangement never hides them. */
  const [touched, setTouched] = useState<string[]>(quote ? ['value', 'contact_id', 'company_id'] : []);
  const [error, setError] = useState('');
  // One save at a time: a double click must not create two records.
  const [busy, once] = useOnce();
  const wanted = useRef(first.id);

  // With a usual deal length set, a date left empty is filled by the server, so the browser must not insist on one.
  const [cycleDays, setCycleDays] = useState<number | null>(null);
  useEffect(() => {
    api<{ deal_cycle_days: number | null }>('/crm-settings')
      .then((s) => setCycleDays(s.deal_cycle_days))
      .catch(() => {});
  }, []);
  const currencies = useCurrencies();
  const currency = currencyOf(currencies, f.currency);
  // A choice only when the company has more than rupees (CRM-42).
  const usable = currencies?.currencies.filter((c) => c.is_active) ?? [];
  const fields = useCustomFields('deal');
  const cust = useCustomFieldNodes('deal', custom, setCustom, stageId);

  // The fields keep their places until the new pipeline's arrangement has arrived.
  const arrival = useFormLayout('deal', pipelineId);
  const [arranged, setArranged] = useState(first.id);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (arrival) setArranged(pipelineId);
  }, [arrival, pipelineId]);

  const choosePipeline = async (id: string) => {
    wanted.current = id;
    setPipelineId(id);
    setError('');
    try {
      const p = await api<FullPipeline>(`/deals/pipelines/${id}`);
      if (wanted.current !== id) return;
      setPipeline(p);
      setStageId(p.stages[0]?.id ?? '');
    } catch (err) {
      if (wanted.current !== id) return;
      // Back to the pipeline whose stages are on screen.
      wanted.current = pipeline.id;
      setPipelineId(pipeline.id);
      setError(err instanceof Error ? err.message : 'Could not load that pipeline');
    }
  };
  const changing = pipelineId !== pipeline.id;

  const stage = pipeline.stages.find((s) => s.id === stageId);
  const required = new Set((stage?.required_fields ?? []).map(formKey));
  const star = (key: string, label: string) => (required.has(key) ? `${label} *` : label);
  const touch = (key: string) => setTouched((t) => (t.includes(key) ? t : [...t, key]));
  const put = (key: keyof typeof f, value: string) => {
    setF((x) => ({ ...x, [key]: value }));
    touch(formKey(key === 'currency' ? 'value' : key));
  };
  const set = (key: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => put(key, e.target.value);
  const mustShow = ['name', ...required, ...touched, ...cust.mustShow, ...(fields ?? []).filter((x) => isRequired(x, stageId) || x.code in custom).map((x) => x.code)];

  /** Choosing a company brings its contacts along (CRM-06); any of them can be taken off before saving. */
  const addPeople = async (companyId: string) => {
    const people = await contactsOfCompany(companyId).catch(() => []);
    if (people.length) setContacts((now) => joinContacts(now, people));
  };

  const save = async () => {
    setError('');
    const value = f.value.includes('-') ? null : parseAmount(f.value, currency.decimals);
    if (f.value.trim() && value === null) return setError(f.currency === 'INR' ? 'Enter the value in rupees, e.g. 1,50,000' : `Enter the value in ${f.currency}, e.g. 1,500`);
    try {
      onCreated(
        await api<Deal>('/deals', {
          method: 'POST',
          body: {
            quote_id: quote?.quote_id,
            name: f.name,
            value,
            currency: f.currency === 'INR' ? undefined : f.currency,
            pipeline_id: pipeline.id,
            stage_id: stageId || undefined,
            win_probability: f.win_probability === '' ? undefined : Number(f.win_probability),
            expected_close_date: f.expected_close_date || undefined,
            start_date: f.start_date || undefined,
            contact_ids: contacts.length ? contacts.map((c) => c.id) : undefined,
            company_id: company?.id,
            source: f.source || undefined,
            deal_type: f.deal_type || undefined,
            owner_id: f.owner_id || undefined,
            description: f.description || undefined,
            custom: customPayload(fields ?? [], custom),
          },
        }),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the deal');
    }
  };

  return (
    <Modal title={quote ? `New deal from quote ${quote.quote_number}` : 'New deal'} onClose={onClose} wide>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!changing) void once(save);
        }}
        onKeyDown={(e) => {
          // Enter in a search box is about the search, not "create the deal now".
          const el = e.target as HTMLElement;
          if (e.key === 'Enter' && el.tagName === 'INPUT' && (el.closest('[data-picker]') || el.getAttribute('role') === 'combobox')) e.preventDefault();
        }}
      >
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <Labeled label="Pipeline">
            <select className={fieldClass} value={pipelineId} onChange={(e) => void choosePipeline(e.target.value)}>
              {pipelines.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </Labeled>
          <Labeled label="Stage">
            <select className={fieldClass} value={stageId} disabled={changing} onChange={(e) => setStageId(e.target.value)}>
              {pipeline.stages.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          </Labeled>
        </div>
        <LayoutFields
          entity="deal"
          pipelineId={arranged}
          customNodes={cust.nodes}
          mustShow={mustShow}
          nodes={{
            name: { wide: true, node: <Labeled label="Deal name *"><input required className={fieldClass} value={f.name} onChange={set('name')} placeholder="200 m silk for Bangalore Silks" /></Labeled> },
            value: {
              node: (
                <div className="flex gap-2">
                  <Labeled label={star('value', `Value (${currency.symbol})`)} className="min-w-0 flex-1">
                    <input inputMode="decimal" required={required.has('value')} className={fieldClass} value={f.value} onChange={set('value')} placeholder={f.currency === 'INR' ? '1,50,000' : '1,500'} />
                  </Labeled>
                  {!quote && usable.length > 1 && (
                    <Labeled label="Currency">
                      <select className={cn(fieldBase, 'w-24')} value={f.currency} onChange={set('currency')}>
                        {usable.map((c) => (
                          <option key={c.code} value={c.code}>{c.code}</option>
                        ))}
                      </select>
                    </Labeled>
                  )}
                </div>
              ),
            },
            win_probability: { node: <Labeled label="Win probability (%)"><input type="number" min={0} max={100} className={fieldClass} value={f.win_probability} onChange={set('win_probability')} placeholder={`${stage?.win_probability ?? 0}, from the stage`} /></Labeled> },
            start_date: { node: <Labeled label="Start date"><input type="date" className={fieldClass} value={f.start_date} onChange={set('start_date')} /></Labeled> },
            expected_close_date: { node: <Labeled label={cycleDays ? 'Expected close date' : star('expected_close_date', 'Expected close date')}><input type="date" required={!cycleDays && required.has('expected_close_date')} className={fieldClass} value={f.expected_close_date} onChange={set('expected_close_date')} />{cycleDays ? <span className="text-sm text-ink-500">Left empty, it is {cycleDays} {cycleDays === 1 ? 'day' : 'days'} from today.</span> : null}</Labeled> },
            // The two pickers are not inside a label: a click in a label is passed on to its first button, which removes the choice.
            contact_id: {
              node: (
                <div role="group" aria-label="Contacts" data-picker className="flex flex-col gap-1">
                  <span className="text-sm font-medium text-ink-700">{star('contact_id', 'Contacts')}</span>
                  <ContactList value={contacts} onChange={(v) => { setContacts(v); touch('contact_id'); }} />
                </div>
              ),
            },
            company_id: {
              node: (
                <div role="group" aria-label="Company" data-picker className="flex flex-col gap-1">
                  <span className="text-sm font-medium text-ink-700">Company</span>
                  <CompanySelect value={company} onChange={(v) => { setCompany(v); touch('company_id'); if (v) void addPeople(v.id); }} />
                  {contacts.length > 0 && !company && <p className="text-xs text-ink-500">Left empty, the deal gets the contact’s company.</p>}
                </div>
              ),
            },
            source: { node: <Labeled label="Source"><ListSelect list="source" value={f.source} onChange={(v) => put('source', v)} empty="Not set" className="w-full" /></Labeled> },
            deal_type: { node: <Labeled label="Deal type"><ListSelect list="deal_type" value={f.deal_type} onChange={(v) => put('deal_type', v)} empty="Not set" className="w-full" /></Labeled> },
            owner: {
              node: (
                <Labeled label={star('owner', 'Owner')}>
                  <select className={fieldClass} value={f.owner_id} onChange={set('owner_id')}>
                    <option value="">Me</option>
                    {activePeople(people).map((p) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>
                </Labeled>
              ),
            },
            description: { wide: true, node: <Labeled label="Description"><textarea className="min-h-16 w-full rounded-md border border-line bg-surface px-3 py-2 text-base" value={f.description} onChange={set('description')} /></Labeled> },
          }}
        />
        {quote && quote.items > 0 && <p className="text-sm text-ink-500">{quote.items === 1 ? 'The item' : `The ${quote.items} items`} of the quote become{quote.items === 1 ? 's' : ''} the products of the deal. An amount you change here stays as you typed it.</p>}
        {quote && <CarriedFields source={{ from: 'quote', id: quote.quote_id, to: 'deal' }} onValues={(v) => setCustom((c) => ({ ...v, ...c }))} />}
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={busy} disabled={changing}>Create deal</Button>
        </div>
      </form>
    </Modal>
  );
}
