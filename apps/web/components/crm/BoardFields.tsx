'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Plus, Settings2 } from 'lucide-react';
import { CompanySelect, type CompanyChoice } from '@/components/crm/CompanySelect';
import { ContactSelect, type ContactChoice } from '@/components/crm/ContactSelect';
import { useCustomFieldNodes } from '@/components/crm/CustomFieldInputs';
import { ListSelect } from '@/components/crm/ListSelect';
import { Button, Labeled, Modal, Tabs, fieldClass } from '@/components/ui';
import { api } from '@/lib/api';
import { BOARD_LABELS, builtIn, saveBoardFields, useBoardFields, type BoardEntity } from '@/lib/board-fields';
import { currencyOf, useCurrencies } from '@/lib/currencies';
import { customPayload, formatCustomValue, isRequired, recordNamesFor, useCustomFields, type CustomField } from '@/lib/custom-fields';
import { formatDay, parseRupees, rupees } from '@/lib/deals';
import { formatMoney } from '@/lib/format';
import { activePeople, formatDate, formatDateTime, personById, type Person } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';

type Kind = 'quick' | 'card';

/** The board's settings: which fields its quick form asks for and its cards show, for oneself or (with the right) for everyone. */
function BoardFieldsDialog({ entity, first, onClose }: { entity: BoardEntity; first: Kind; onClose: () => void }) {
  const board = useBoardFields(entity);
  const custom = useCustomFields(entity);
  const hasQuick = !!board?.fields.quick.length;
  const [tab, setTab] = useState<Kind>(first);
  const kind: Kind = hasQuick ? tab : 'card';
  // What the person has ticked and not saved yet, per list.
  const [edited, setEdited] = useState<Partial<Record<Kind, string[]>>>({});
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [busy, once] = useOnce();

  const labels = useMemo(() => ({ ...BOARD_LABELS, ...Object.fromEntries((custom ?? []).map((f) => [f.code, f.label])) }), [custom]);
  if (!board) {
    return (
      <Modal title="Board settings" onClose={onClose}>
        <p role="status" className="text-ink-500">Loading the fields…</p>
      </Modal>
    );
  }
  const all = [...board.fields[kind], ...(custom ?? []).map((f) => f.code)];
  const chosen = (edited[kind] ?? board[kind] ?? builtIn(entity, kind)).filter((k) => all.includes(k));
  const toggle = (k: string) => {
    setSaved('');
    setEdited((e) => ({ ...e, [kind]: chosen.includes(k) ? chosen.filter((x) => x !== k) : [...chosen, k] }));
  };
  const save = (scope: 'me' | 'standard', list: string[] | null) =>
    void once(async () => {
      setError('');
      setSaved('');
      try {
        await saveBoardFields(entity, scope, { [kind]: list });
        setEdited((e) => ({ ...e, [kind]: undefined }));
        setSaved(list === null ? 'Back to the default fields.' : scope === 'me' ? 'Saved for you.' : board.mine[kind] ? 'Saved for everyone. You still see your own choice.' : 'Saved for everyone. People who chose their own fields keep them.');
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not save the fields');
      }
    });
  return (
    <Modal title="Board settings" onClose={onClose}>
      {hasQuick && (
        <Tabs
          tabs={[{ id: 'quick', label: 'Quick form' }, { id: 'card', label: 'Cards' }]}
          value={kind}
          onChange={(id) => {
            setTab(id as Kind);
            setError('');
            setSaved('');
          }}
          label="What to set up"
          idPrefix="board-fields"
        />
      )}
      <p className="text-sm text-ink-500">{kind === 'quick' ? 'The form always asks for the name, and for whatever the stage needs. Choose what else it asks for.' : 'A card always shows the name. Choose what else it shows; an empty field is left out.'}</p>
      <fieldset disabled={busy || (!board.can_own && !board.can_standard)} className="grid grid-cols-1 gap-2 md:grid-cols-2">
        <legend className="sr-only">Fields</legend>
        {all.map((k) => (
          <label key={k} className="flex items-center gap-2 text-base">
            <input type="checkbox" checked={chosen.includes(k)} onChange={() => toggle(k)} />
            {labels[k] ?? k}
          </label>
        ))}
      </fieldset>
      {!board.can_own && !board.can_standard && <p className="text-sm text-ink-500">Your role does not let you arrange your own forms. Ask an admin if you need to.</p>}
      {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
      {saved && <p role="status" className="text-sm text-success-strong">{saved}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        {board.mine[kind] && board.can_own && <Button disabled={busy} onClick={() => save('me', null)}>Use the default</Button>}
        {board.can_standard && <Button disabled={busy} onClick={() => save('standard', chosen)}>Save for everyone</Button>}
        {board.can_own && <Button variant="primary" disabled={busy} onClick={() => save('me', chosen)}>Save for me</Button>}
      </div>
    </Modal>
  );
}

/** Opens the board's settings. */
export function BoardSettings({ entity }: { entity: BoardEntity }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" leadingIcon={<Settings2 size={14} />} onClick={() => setOpen(true)}>
        Board settings
      </Button>
      {open && <BoardFieldsDialog entity={entity} first="card" onClose={() => setOpen(false)} />}
    </>
  );
}

/** Everything a card's chosen fields need besides the record: null while nothing was chosen, and the card then keeps its built-in look. */
export interface CardSetup {
  keys: string[];
  custom: CustomField[];
  names: Record<string, string>;
}

/** The fields somebody chose for this board's cards, with the names of the records that link fields on these cards point at. */
export function useCardSetup(entity: BoardEntity, rows: { custom?: Record<string, unknown> }[], on = true): CardSetup | null {
  const keys = useBoardFields(entity, on)?.card ?? null;
  const fields = useCustomFields(entity);
  const custom = useMemo(() => (fields ?? []).filter((f) => keys?.includes(f.code)), [fields, keys]);
  const [names, setNames] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!on || !custom.some((f) => f.type === 'record')) return;
    let live = true;
    void recordNamesFor(custom, rows).then((n) => live && setNames(n));
    return () => {
      live = false;
    };
  }, [custom, rows, on]);
  return useMemo(() => (keys ? { keys, custom, names } : null), [keys, custom, names]);
}

const DAYS = ['expected_close_date', 'start_date', 'invoice_date', 'due_date'];
const PAISE = ['total_in_paise', 'paid_amount_in_paise', 'amount_in_paise'];

/** The chosen fields of one card, in the order they were chosen; a field without a value is left out. */
export function CardFields({ setup, record, people }: { setup: CardSetup; record: object; people: Person[] }) {
  const currencies = useCurrencies();
  const r = record as Record<string, unknown>;
  const show = (k: string): string => {
    const f = setup.custom.find((x) => x.code === k);
    if (f) return formatCustomValue(f, (r.custom as Record<string, unknown> | undefined)?.[k], { people, names: setup.names });
    if (k === 'due_in_paise') {
      const due = Number(r.total_in_paise) - Number(r.paid_amount_in_paise);
      return due > 0 ? rupees(due) : '';
    }
    const v = r[k === 'contact_id' ? 'contact_name' : k === 'company_id' ? 'company_name' : k];
    if (v === null || v === undefined || v === '') return '';
    if (k === 'owner_id') return personById(people, String(v))?.name ?? '';
    if (k === 'value' || k === 'expected_value') return Number(v) ? formatMoney(Number(v), currencyOf(currencies, r.currency as string | undefined)) : '';
    if (PAISE.includes(k)) return Number(v) ? rupees(Number(v)) : '';
    if (k === 'win_probability') return `${v}%`;
    if (DAYS.includes(k)) return formatDay(String(v));
    if (k === 'next_deadline' || k === 'last_activity_at') return formatDateTime(String(v));
    if (k === 'created_at' || k === 'updated_at') return formatDate(String(v));
    return String(v);
  };
  const label = (k: string) => setup.custom.find((x) => x.code === k)?.label ?? BOARD_LABELS[k] ?? k;
  const rows = setup.keys.map((k) => [k, show(k)] as const).filter(([, v]) => v);
  if (!rows.length) return null;
  return (
    <dl className="flex flex-col gap-1 text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="min-w-0">
          <dt className="text-xs text-ink-500">{label(k)}</dt>
          <dd className="line-clamp-2 break-words text-ink-700">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * "+" at the top of a board's column (CRM-03, CRM-06): a short form that adds a record straight into that stage. It asks for the name, the
 * fields chosen in the board's settings, and always for the ones the stage needs, so what it offers can be saved.
 */
export function QuickAdd({
  entity,
  noun,
  stageKey,
  stageName,
  first,
  required = [],
  people,
  path,
  body,
  onAdded,
}: {
  entity: BoardEntity;
  /** What is added, as in "Quick lead". */
  noun: string;
  stageKey: string;
  stageName: string;
  /** The first stage's button says what it adds; the others show a plus. */
  first: boolean;
  /** The stage's required standard fields. */
  required?: string[];
  people: Person[];
  /** Where the record is sent, and what goes along with the fields (its stage and pipeline). */
  path: string;
  body: Record<string, unknown>;
  onAdded: (name: string, created: Record<string, unknown>) => void;
}) {
  const [open, setOpen] = useState(false);
  const label = `Quick ${noun}`;
  return (
    <>
      <Button size="sm" variant={first ? 'secondary' : 'ghost'} aria-expanded={open} aria-label={first ? undefined : `${label} in ${stageName}`} leadingIcon={<Plus size={14} />} onClick={() => setOpen(!open)} className="w-full justify-center">
        {first ? label : ''}
      </Button>
      {open && (
        <QuickForm
          {...{ entity, noun, stageKey, stageName, required, people, path, body }}
          onClose={() => setOpen(false)}
          onAdded={(name, created) => {
            setOpen(false);
            onAdded(name, created);
          }}
        />
      )}
    </>
  );
}

function QuickForm({ entity, noun, stageKey, stageName, required, people, path, body, onClose, onAdded }: Omit<Parameters<typeof QuickAdd>[0], 'first' | 'required'> & { required: string[]; onClose: () => void }) {
  const board = useBoardFields(entity);
  const fields = useCustomFields(entity);
  const [name, setName] = useState('');
  const [f, setF] = useState<Record<string, string>>({});
  const [contact, setContact] = useState<ContactChoice | null>(null);
  const [company, setCompany] = useState<CompanyChoice | null>(null);
  const [custom, setCustom] = useState<Record<string, unknown>>({});
  const cust = useCustomFieldNodes(entity, custom, setCustom, stageKey);
  const [choosing, setChoosing] = useState(false);
  const [error, setError] = useState('');
  const [busy, once] = useOnce();

  const needed = [...required, ...(fields ?? []).filter((x) => isRequired(x, stageKey)).map((x) => x.code)];
  // What the stage needs comes along even when nobody chose it; a value already typed stays when the choice changes.
  const typed = [...Object.keys(f).filter((k) => f[k]), ...Object.keys(custom), ...(contact ? ['contact_id'] : []), ...(company ? ['company_id'] : [])];
  const keys = [...new Set([...(board?.quick ?? builtIn(entity, 'quick')), ...needed, ...typed])];
  const star = (k: string) => `${BOARD_LABELS[k] ?? k}${required.includes(k) ? ' *' : ''}`;
  const text = (k: string, more: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <Labeled label={star(k)}>
      <input required={required.includes(k)} className={fieldClass} value={f[k] ?? ''} onChange={(e) => setF({ ...f, [k]: e.target.value })} {...more} />
    </Labeled>
  );
  const picker = (k: string, node: ReactNode) => (
    <div role="group" aria-label={BOARD_LABELS[k]} data-picker className="flex flex-col gap-1">
      <span className="text-sm font-medium text-ink-700">{star(k)}</span>
      {node}
    </div>
  );
  const node = (k: string): ReactNode => {
    if (cust.nodes[k]) return cust.nodes[k].node;
    switch (k) {
      case 'phone':
        return text(k, { type: 'tel', inputMode: 'tel', placeholder: '98765 43210' });
      case 'email':
        return text(k, { type: 'email' });
      case 'value':
      case 'expected_value':
      case 'amount_in_paise':
        return text(k, { inputMode: 'decimal', placeholder: '₹1,50,000' });
      case 'expected_close_date':
      case 'start_date':
        return text(k, { type: 'date' });
      case 'gstin':
        return text(k, { maxLength: 15 });
      case 'source':
      case 'deal_type':
        return <Labeled label={star(k)}><ListSelect list={k} value={f[k] ?? ''} onChange={(v) => setF({ ...f, [k]: v })} empty="Not set" className="w-full" /></Labeled>;
      case 'contact_id':
        return picker(k, <ContactSelect value={contact} onChange={setContact} />);
      case 'company_id':
        return picker(k, <CompanySelect value={company} onChange={setCompany} />);
      case 'owner_id':
        return (
          <Labeled label={star(k)}>
            <select required={required.includes(k)} className={fieldClass} value={f[k] ?? ''} onChange={(e) => setF({ ...f, [k]: e.target.value })}>
              <option value="">{entity === 'lead' ? 'Let the rules decide' : 'Me'}</option>
              {activePeople(people).map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </Labeled>
        );
      case 'notes':
      case 'description':
        return <Labeled label={star(k)}><textarea className="min-h-16 w-full rounded-md border border-line bg-surface px-3 py-2 text-base" value={f[k] ?? ''} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></Labeled>;
      default:
        return BOARD_LABELS[k] ? text(k) : null;
    }
  };
  const save = async () => {
    setError('');
    const out: Record<string, unknown> = {};
    for (const [k, raw] of Object.entries(f)) {
      const v = raw.trim();
      if (!v) continue;
      if (k === 'value' || k === 'expected_value' || k === 'amount_in_paise') {
        const paise = v.includes('-') ? null : parseRupees(v);
        if (paise === null) return setError(`Enter the ${BOARD_LABELS[k].toLowerCase()} in rupees, like 1,50,000`);
        out[k] = paise;
      } else out[k] = v;
    }
    if (contact) out.contact_id = contact.id;
    if (company) out.company_id = company.id;
    for (const k of ['contact_id', 'company_id', 'source']) if (required.includes(k) && !out[k]) return setError(`“${stageName}” needs the ${BOARD_LABELS[k].toLowerCase()}.`);
    // A record needs somebody: a deal or an item is one's own unless the form says otherwise, as in the full form.
    if (entity !== 'lead' && !out.owner_id) out.owner_id = localStorage.getItem('userId') ?? undefined;
    try {
      const created = await api<Record<string, unknown>>(path, { method: 'POST', body: { ...body, ...out, [entity.startsWith('type:') ? 'title' : 'name']: name.trim(), custom: customPayload(fields ?? [], custom) } });
      onAdded(name.trim(), created);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Could not add the ${noun}`);
    }
  };
  return (
    <form
      aria-label={`Quick ${noun} in ${stageName}`}
      className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-3"
      onSubmit={(e) => {
        e.preventDefault();
        void once(save);
      }}
      onKeyDown={(e) => {
        const el = e.target as HTMLElement;
        const picking = !!el.closest('[data-picker]') || el.getAttribute('role') === 'combobox';
        // Enter in a search box is about the search; Escape closes the form, unless a list in it is open.
        if (e.key === 'Enter' && el.tagName === 'INPUT' && picking) e.preventDefault();
        if (e.key === 'Escape' && !picking && !choosing) onClose();
      }}
    >
      <Labeled label="Name *">
        <input autoFocus required maxLength={200} className={fieldClass} value={name} onChange={(e) => setName(e.target.value)} />
      </Labeled>
      {keys.map((k) => {
        const n = node(k);
        return n && <div key={k} className="min-w-0">{n}</div>;
      })}
      {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
      <div className="flex gap-2">
        <Button type="submit" size="sm" variant="primary" disabled={busy}>{busy ? 'Adding…' : 'Add'}</Button>
        <Button type="button" size="sm" onClick={onClose}>Cancel</Button>
      </div>
      <button type="button" className="w-fit text-sm text-primary hover:underline" onClick={() => setChoosing(true)}>Choose fields</button>
      {choosing && <BoardFieldsDialog entity={entity} first="quick" onClose={() => setChoosing(false)} />}
    </form>
  );
}
