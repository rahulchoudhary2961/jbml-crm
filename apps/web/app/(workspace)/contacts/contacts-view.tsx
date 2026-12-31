'use client';

import { can, useAccess } from '@/lib/access';
import { Boxes } from '@/components/crm/Boxes';
import { RecordTimeline } from '@/components/crm/RecordTimeline';
import { Activities } from '@/components/crm/Activities';
import { LinkedItems } from '@/components/crm/LinkedItems';
import { WorkflowPanel } from '@/components/crm/WorkflowPanel';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ListSelect } from '@/components/crm/ListSelect';
import { useCustomFieldNodes } from '@/components/crm/CustomFieldInputs';
import { LayoutFields } from '@/components/crm/LayoutFields';
import { PointsField, cleanPointList, pointsOf, type Point } from '@/components/crm/PointsField';
import { Avatar, Button, Labeled, Modal, Tabs, fieldBase, fieldClass, confirmAction } from '@/components/ui';
import { formatPhone } from '@/lib/format';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { useDisplay, when } from '@/lib/display-settings';
import { downloadExport, waNumber, type ExportFormat } from '@/lib/csv';
import { useListNames } from '@/lib/crm-lists';
import { formatCustomValue, recordNamesFor, SORTABLE_TYPES, useCustomFields } from '@/lib/custom-fields';
import { activePeople, formatDate, personById, type Person } from '@/lib/tasks';
import { SavedViewsBar, shownColumns, type ColumnSpec, type SavedView } from '@/components/crm/SavedViews';
import { CustomFilters } from '@/components/crm/CustomFilters';
import { ExportMenu } from '@/components/crm/ExportMenu';
import { CompanySelect } from '@/components/crm/CompanySelect';
import { ErrorState, StateBox } from '../tasks/task-ui';
import { useOnce } from '@/lib/use-once';
import { InlineCell, customInline } from '@/components/crm/InlineCell';
import { RowMenu } from '@/components/crm/RowMenu';
import { PersonFilter } from '@/components/crm/PersonFilter';
import { useListChannel } from '@/components/crm/useListChannel';
import { BulkTaskDialog } from '@/components/crm/BulkTaskDialog';
import { BulkObserversDialog, Observers } from '@/components/crm/Observers';
import { ImportCompanies } from './import-companies';
import { FindDuplicates } from '@/components/crm/DuplicatesDialog';
import { MergeButton } from '@/components/crm/MergeRecords';
import { ClientDetailsFields, ClientDetailsList } from '@/components/crm/ClientDetails';
import { ClientDetailSets, ClientDetailSetsList } from '@/components/crm/ClientDetailSets';
import type { ClientDetails, DetailSet } from '@/lib/detail-templates';
import { ImportContacts } from './import-contacts';

export interface Contact {
  id: string;
  company_id: string | null;
  company_name: string | null;
  display_name?: string | null;
  first_name: string;
  last_name: string | null;
  email: string | null;
  /** As typed; phone_normalized (+91…) is for matching. */
  phone?: string | null;
  phone_normalized: string | null;
  state_code?: string | null;
  title: string | null;
  department: string | null;
  billing_address: string | null;
  shipping_address: string | null;
  contact_type?: string | null;
  salutation?: string | null;
  /** Full person fields (CRM-28). phone and email are the primary entry of phones and emails. */
  phones?: Point[];
  emails?: Point[];
  source?: string | null;
  source_description?: string | null;
  visible_to_all?: boolean;
  owner_id?: string | null;
  /** Left out of exports when false (CRM-34). */
  include_in_export?: boolean;
  /** Custom field values by field code (ADM-13). */
  custom?: Record<string, unknown>;
  created_at: string;
  /** The kind of client and its legal details (CRM-08). */
  detail_template_id?: string | null;
  details?: Record<string, string>;
  detail_sets?: DetailSet[];
  /** Whether this person may change the record (CRM-34 inline edit), by the database's own rule. */
  can_edit?: boolean;
}
export interface Company {
  id: string;
  name: string;
  gstin: string | null;
  pan: string | null;
  state_code: string | null;
  website: string | null;
  industry: string | null;
  employee_count: number | null;
  /** The primary phone and email: the first entry of phones and emails (CRM-28). */
  phone: string | null;
  email?: string | null;
  phones?: Point[];
  emails?: Point[];
  billing_address: string | null;
  shipping_address: string | null;
  contact_count: number;
  company_type?: string | null;
  company_size?: string | null;
  detail_template_id?: string | null;
  details?: Record<string, string>;
  detail_sets?: DetailSet[];
  owner_id?: string | null;
  include_in_export?: boolean;
  custom?: Record<string, unknown>;
  created_at: string;
  can_edit?: boolean;
}

const fullName = (c: Contact) => c.display_name ?? [c.first_name, c.last_name].filter(Boolean).join(' ');
const initials = (c: Contact) => `${c.first_name[0] ?? ''}${c.last_name?.[0] ?? c.first_name[1] ?? ''}`.toUpperCase();

const PAGE = 50;
type Tab = 'people' | 'companies';
/** The columns a list can show after the name, in the usual order; custom fields follow (CRM-34). Each one's id is also its sort. */
const COLUMNS: Record<Tab, ColumnSpec[]> = {
  people: [
    { id: 'company', label: 'Company' },
    { id: 'phone', label: 'Phone' },
    { id: 'email', label: 'Email' },
    { id: 'title', label: 'Title' },
    { id: 'source', label: 'Source' },
    { id: 'owner', label: 'Owner' },
    { id: 'created', label: 'Created' },
  ],
  companies: [
    { id: 'gstin', label: 'GSTIN' },
    { id: 'industry', label: 'Industry' },
    { id: 'type', label: 'Type' },
    { id: 'size', label: 'Size' },
    { id: 'state', label: 'State code' },
    { id: 'phone', label: 'Phone' },
    { id: 'email', label: 'Email' },
    { id: 'people', label: 'People' },
    { id: 'owner', label: 'Owner' },
    { id: 'created', label: 'Created' },
  ],
};
const USUAL: Record<Tab, string[]> = { people: ['company', 'phone', 'email', 'title', 'owner'], companies: ['gstin', 'industry', 'phone', 'people', 'owner'] };
/** Columns the server does not sort by. */
const UNSORTED = ['gstin'];
const CUSTOM_CODE = /^cf_[0-9a-f]{10}$/;
interface PeoplePage {
  contacts: Contact[];
  total: number;
  /** People that exist before any filter, so "none yet" is told apart from "none match". */
  all_count: number;
}
interface CompanyPage {
  companies: Company[];
  total: number;
  all_count: number;
}

/** A column heading that sorts the list by it; click again to reverse. */
function SortHead({ id, label, sort, dir, onSort, right }: { id: string; label: string; sort: string; dir: 'asc' | 'desc'; onSort: (id: string) => void; right?: boolean }) {
  return (
    <th className={cn('p-3', right ? 'text-right' : 'text-left')} aria-sort={sort === id ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className="font-medium hover:text-ink" onClick={() => onSort(id)}>
        {label}
        {sort === id && <span aria-hidden> {dir === 'asc' ? '▲' : '▼'}</span>}
      </button>
    </th>
  );
}

/** Contacts and companies (CRM-08): filtered, sorted and paged by the server, so both lists stay correct with any number of records (CRM-34). */
export function ContactsView() {
  const access = useAccess();
  const canEditPeople = can(access, 'contact', 'edit');
  const canEditCompanies = can(access, 'company', 'edit');
  const params = useSearchParams();
  const [tab, setTab] = useState<Tab>(params.get('company') ? 'companies' : 'people');
  const display = useDisplay();
  const [pdata, setPdata] = useState<PeoplePage | null>(null);
  const [odata, setOdata] = useState<CompanyPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [query, setQuery] = useState('');
  const [owner, setOwner] = useState('any');
  const [custom, setCustom] = useState<Record<string, string>>({});
  const [columnsOf, setColumnsOf] = useState(USUAL);
  const [names, setNames] = useState<Record<string, string>>({});
  const [sort, setSort] = useState('name');
  const [dir, setDir] = useState<'asc' | 'desc'>('asc');
  const [page, setPage] = useState(0);
  const [team, setTeam] = useState<Person[]>([]);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [allMatching, setAllMatching] = useState(false);
  const [bulk, setBulk] = useState<'assign' | 'delete' | null>(null);
  const [bulkOwner, setBulkOwner] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);
  const [selected, setSelected] = useState<{ type: 'person' | 'company'; id: string } | null>(() => {
    const person = params.get('open');
    const company = params.get('company');
    return person ? { type: 'person', id: person } : company ? { type: 'company', id: company } : null;
  });
  // The record open in the side panel is fetched on its own: it need not be on the page the list shows.
  const [detailPerson, setDetailPerson] = useState<Contact | null>(null);
  const [detailCompany, setDetailCompany] = useState<Company | null>(null);
  const [colleagues, setColleagues] = useState<Contact[]>([]);
  const [version, setVersion] = useState(0);
  const [editing, setEditing] = useState<{ type: 'person' | 'company'; id?: string; companyId?: string } | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const peopleFields = useCustomFields('contact');
  const companyFields = useCustomFields('company');
  const fields = tab === 'people' ? peopleFields : companyFields;
  const sourceNames = useListNames('source');
  const typeNames = useListNames('company_type');
  const sizeNames = useListNames('company_size');
  const openPerson = params.get('open');
  const openCompany = params.get('company');
  useEffect(() => {
    // A search result opened while already on this page: follow the URL.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (openPerson) setSelected({ type: 'person', id: openPerson });
    else if (openCompany) {
      setTab('companies');
      setSelected({ type: 'company', id: openCompany });
    }
  }, [openPerson, openCompany]);

  /** The filters every request carries; the server does the filtering, sorting and paging. */
  const filterQs = useMemo(() => {
    const qs = new URLSearchParams();
    if (query.trim()) qs.set('search', query.trim());
    if (owner !== 'any') qs.set('owner', owner);
    // A saved view may name a custom field that was deleted since: it neither filters nor sorts.
    for (const [code, v] of Object.entries(custom)) if (!fields || fields.some((f) => f.code === code)) qs.set(code, v);
    const sortGone = CUSTOM_CODE.test(sort) && !fields?.some((f) => f.code === sort && SORTABLE_TYPES.includes(f.type));
    if (!sortGone && !(sort === 'name' && dir === 'asc')) {
      qs.set('sort', sort);
      qs.set('dir', dir);
    }
    return qs.toString();
  }, [query, owner, custom, fields, sort, dir]);

  const asked = useRef(0);
  const load = useCallback(async () => {
    // Only the newest question's answer counts: a slow older one must not replace it.
    const mine = ++asked.current;
    try {
      // The open tab gets a page; the other only reports how many exist, for the tab's count.
      const [p, o] = await Promise.all([
        api<PeoplePage>(`/contacts/list?${tab === 'people' ? filterQs : ''}&take=${tab === 'people' ? PAGE : 1}&skip=${tab === 'people' ? page * PAGE : 0}`),
        api<CompanyPage>(`/companies/list?${tab === 'companies' ? filterQs : ''}&take=${tab === 'companies' ? PAGE : 1}&skip=${tab === 'companies' ? page * PAGE : 0}`),
      ]);
      if (mine !== asked.current) return;
      setPdata(p);
      setOdata(o);
      setError(null);
    } catch (err) {
      if (mine === asked.current) setError(err);
    } finally {
      if (mine === asked.current) setLoading(false);
    }
  }, [tab, filterQs, page]);
  // Other open tabs say when a contact or company changed (crm-modules.md §3.6).
  const reload = useCallback(() => void load(), [load]);
  const announce = useListChannel('crm-contacts', reload);
  const [taskFor, setTaskFor] = useState(false);
  const [watchFor, setWatchFor] = useState(false);
  const [openFailed, setOpenFailed] = useState<{ target: { type: 'person' | 'company'; id: string }; text: string } | null>(null);
  useEffect(() => {
    // Loading data from the API when the filters change is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);
  const loadTeam = useCallback(() => void api<{ people: Person[] }>('/people').then((d) => setTeam(d.people)).catch(() => {}), []);
  useEffect(() => loadTeam(), [loadTeam]);
  useEffect(() => {
    // A different filter, page or tab is a different set of records: "all matching" no longer means what it did.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setAllMatching(false);
  }, [filterQs, page, tab]);

  // Fetch the open record, and a company's other people, by id.
  useEffect(() => {
    if (!selected) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setDetailPerson(null);
      setDetailCompany(null);
      setColleagues([]);
      return;
    }
    let live = true;
    (async () => {
      try {
        let company: Company | null = null;
        let person: Contact | null = null;
        if (selected.type === 'person') {
          person = await api<Contact>(`/contacts/${selected.id}`);
          // A person can be open to someone whose role does not show their company: then the panel shows the person alone.
          if (person.company_id) company = await api<Company>(`/companies/${person.company_id}`).catch(() => null);
        } else {
          company = await api<Company>(`/companies/${selected.id}`);
        }
        const mates = company ? (await api<{ contacts: Contact[] }>(`/contacts/list?company_id=${company.id}&take=20`)).contacts.filter((c) => c.id !== person?.id) : [];
        if (!live) return;
        setDetailPerson(person);
        setDetailCompany(company ? { ...company, contact_count: company.contact_count ?? 0 } : null);
        setColleagues(mates);
        setOpenFailed(null);
      } catch (err) {
        if (!live) return;
        setOpenFailed({ target: selected, text: err instanceof Error ? err.message : 'Please try again.' });
        setSelected(null);
      }
    })();
    return () => {
      live = false;
    };
  }, [selected, version]);

  const rows = useMemo<(Contact | Company)[]>(() => (tab === 'people' ? (pdata?.contacts ?? []) : (odata?.companies ?? [])), [tab, pdata, odata]);
  const total = tab === 'people' ? (pdata?.total ?? 0) : (odata?.total ?? 0);
  const allCount = tab === 'people' ? (pdata?.all_count ?? 0) : (odata?.all_count ?? 0);
  const pages = Math.max(1, Math.ceil(total / PAGE));
  const safePage = Math.min(page, pages - 1);
  const filtersOn = !!query.trim() || owner !== 'any' || Object.keys(custom).length > 0;
  const allColumns: ColumnSpec[] = [...COLUMNS[tab], ...(fields ?? []).map((f) => ({ id: f.code, label: f.label }))];
  const columns = columnsOf[tab];
  const shown = shownColumns(columns, allColumns);
  const linkedKey = (fields ?? []).filter((f) => f.type === 'record' && columns.includes(f.code)).map((f) => f.code).join();
  useEffect(() => {
    // The names behind the links to records that the list shows.
    if (!linkedKey || !fields) return;
    let live = true;
    void recordNamesFor(fields.filter((f) => linkedKey.split(',').includes(f.code)), rows).then((n) => live && setNames(n));
    return () => {
      live = false;
    };
  }, [linkedKey, fields, rows]);
  const ids = rows.map((r) => r.id);
  const pageTicked = ids.filter((id) => ticked.has(id));
  const bulkCount = allMatching ? total : pageTicked.length;

  const changed = (msg: string) => {
    setNotice({ ok: true, text: msg });
    setVersion((v) => v + 1);
    void load();
    announce();
  };
  const switchTab = (t: Tab) => {
    setTab(t);
    setSort('name');
    setDir('asc');
    setPage(0);
    setTicked(new Set());
    setOwner('any');
    setQuery('');
    setCustom({});
  };
  const sortBy = (key: string) => {
    if (sort === key) setDir(dir === 'asc' ? 'desc' : 'asc');
    else {
      setSort(key);
      setDir(key === 'created' || key === 'people' ? 'desc' : 'asc');
    }
    setPage(0);
  };
  const resetFilters = () => {
    setQuery('');
    setOwner('any');
    setCustom({});
    setPage(0);
  };
  const applyView = (v: SavedView | null) => {
    const f = v?.filters ?? {};
    setQuery(f.search ?? '');
    setOwner(f.owner ?? 'any');
    setCustom(Object.fromEntries(Object.entries(f).filter(([k, val]) => CUSTOM_CODE.test(k) && val)));
    // A view saved before these lists had columns to choose holds none: it opens with the usual ones.
    setColumnsOf((c) => ({ ...c, [tab]: v?.columns.length ? v.columns : USUAL[tab] }));
    setSort(f.sort || 'name');
    setDir(f.dir === 'desc' ? 'desc' : 'asc');
    setPage(0);
    setTicked(new Set());
  };

  const runBulk = async () => {
    if (!bulk) return;
    const which = allMatching ? { filter: Object.fromEntries(new URLSearchParams(filterQs)) } : { ids: pageTicked };
    setBulkBusy(true);
    try {
      const r = await api<{ updated: number; skipped: { id: string }[] }>(`/${tab === 'people' ? 'contacts' : 'companies'}/bulk`, {
        method: 'POST',
        body: bulk === 'assign' ? { ...which, action: 'assign', owner_id: bulkOwner || null } : { ...which, action: 'delete' },
      });
      setNotice({ ok: r.skipped.length === 0, text: `${r.updated} ${bulk === 'delete' ? 'deleted' : 'handed over'}.${r.skipped.length ? ` ${r.skipped.length} left as they were (not yours to change).` : ''}` });
      setTicked(new Set());
      setAllMatching(false);
      setBulk(null);
      setBulkOwner('');
      if (selected && bulk === 'delete') setSelected(null);
      await load();
      announce();
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Could not update them' });
    } finally {
      setBulkBusy(false);
    }
  };

  /** "Visible to everyone" for the ticked records, or all matching (Bitrix24's "make public"). */
  const setVisible = async (visible: boolean) => {
    const which = allMatching ? { filter: Object.fromEntries(new URLSearchParams(filterQs)) } : { ids: pageTicked };
    try {
      const r = await api<{ updated: number; skipped: { id: string }[] }>(`/${tab === 'people' ? 'contacts' : 'companies'}/bulk`, { method: 'POST', body: { ...which, action: 'visibility', visible_to_all: visible } });
      setNotice({ ok: r.skipped.length === 0, text: `${r.updated} ${visible ? 'made visible to everyone' : 'hidden from people who only see shared records'}.${r.skipped.length ? ` ${r.skipped.length} left as they were (not yours to change).` : ''}` });
      setTicked(new Set());
      setAllMatching(false);
      await load();
      announce();
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Could not update them' });
    }
  };

  const deleteRow = async (id: string, name: string) => {
    if (!(await confirmAction(`Delete ${name}? It moves to the recycle bin for 30 days.`))) return;
    try {
      await api(`/${tab === 'people' ? 'contacts' : 'companies'}/bulk`, { method: 'POST', body: { ids: [id], action: 'delete' } });
      setNotice({ ok: true, text: `${name} moved to the recycle bin.` });
      if (selected?.id === id) setSelected(null);
      await load();
      announce();
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Could not delete it' });
    }
  };

  const exportList = async (format: ExportFormat) => {
    // The server makes the file: this list's filters, only what you may see, records marked "do not include in export" left out.
    try {
      const note = await downloadExport(tab === 'people' ? 'contacts' : 'companies', filterQs, format);
      if (note) setNotice({ ok: true, text: note });
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Could not export' });
    }
  };

  const selPerson = detailPerson ?? undefined;
  const selCompany = detailCompany ?? undefined;
  const ownerName = (id: string | null | undefined) => (id ? (personById(team, id)?.name ?? '—') : '—');
  const ownerOptions = activePeople(team).map((p) => ({ value: p.id, label: p.name }));
  /** An owner's name filters the list to their records when clicked. */
  const ownerCell = (id: string | null | undefined) =>
    id && personById(team, id) ? (
      <PersonFilter name={ownerName(id)} onFilter={() => { setOwner(id); setPage(0); }}>
        {ownerName(id)}
      </PersonFilter>
    ) : (
      ownerName(id)
    );

  /** Inline edit (CRM-34): one field through the record's own update, then that row is patched in place. */
  const savePerson = async (id: string, body: Record<string, unknown>) => {
    const next = await api<Contact>(`/contacts/${id}`, { method: 'PUT', body });
    setPdata((d) => (d ? { ...d, contacts: d.contacts.map((c) => (c.id === id ? { ...c, ...next, can_edit: c.can_edit } : c)) } : d));
    announce();
  };
  const saveCompany = async (id: string, body: Record<string, unknown>) => {
    const next = await api<Company>(`/companies/${id}`, { method: 'PUT', body });
    setOdata((d) => (d ? { ...d, companies: d.companies.map((c) => (c.id === id ? { ...c, ...next, contact_count: c.contact_count, can_edit: c.can_edit } : c)) } : d));
    announce();
  };
  /** Handing one record over goes through the same check as handing many (bulk assign). */
  const handOver = async (kind: 'contacts' | 'companies', id: string, owner: string | number | null) => {
    const r = await api<{ updated: number }>(`/${kind}/bulk`, { method: 'POST', body: { ids: [id], action: 'assign', owner_id: owner } });
    if (r.updated === 0) throw new Error('Your role does not let you hand this over');
    announce();
    if (kind === 'contacts') setPdata((d) => (d ? { ...d, contacts: d.contacts.map((c) => (c.id === id ? { ...c, owner_id: (owner as string) ?? null } : c)) } : d));
    else setOdata((d) => (d ? { ...d, companies: d.companies.map((c) => (c.id === id ? { ...c, owner_id: (owner as string) ?? null } : c)) } : d));
  };

  /** A dropdown's names, with the value a record has now even when the list no longer holds it. */
  const choices = (list: string[], now: string | null | undefined) => [...(now && !list.includes(now) ? [now] : []), ...list].map((n) => ({ value: n, label: n }));
  /** Amounts and numbers stand on the right, heading and cell alike. */
  const onRight = (id: string) => ['money', 'number'].includes(fields?.find((f) => f.code === id)?.type ?? '');
  const heading = (c: ColumnSpec) => {
    const f = fields?.find((x) => x.code === c.id);
    if (UNSORTED.includes(c.id) || (f && !SORTABLE_TYPES.includes(f.type))) return <th key={c.id} className="p-3 text-left">{c.label}</th>;
    return <SortHead key={c.id} id={c.id} label={c.label} sort={sort} dir={dir} onSort={sortBy} right={onRight(c.id)} />;
  };
  const customCell = (id: string, r: Contact | Company, who: string, editable: boolean, save: (id: string, body: Record<string, unknown>) => Promise<void>) => {
    const f = fields?.find((x) => x.code === id);
    if (!f) return <td key={id} className="p-3" />;
    const text = formatCustomValue(f, r.custom?.[id], { people: team, names }) || '—';
    const inline = customInline(f, r.custom?.[id]);
    return (
      <td key={id} className={cn('max-w-64 p-3 text-ink-700', onRight(id) && 'text-right')}>
        {inline ? <InlineCell display={text} raw={inline.raw} kind={inline.kind} options={inline.options} canEdit={editable} label={`${f.label} of ${who}`} onSave={(v) => save(r.id, { custom: { [id]: inline.send(v) } })} /> : text}
      </td>
    );
  };
  /** One cell of the people list, by its column. */
  const personCell = (id: string, p: Contact): ReactNode => {
    const editable = !!p.can_edit && canEditPeople;
    switch (id) {
      case 'company':
        return <td key={id} className="p-3 text-ink-700">{p.company_name ?? '—'}</td>;
      case 'phone':
        return <td key={id} className="whitespace-nowrap p-3 text-ink-700">{p.phone_normalized ? <a href={`tel:${p.phone_normalized}`} className="hover:underline">{formatPhone(p.phone_normalized)}</a> : '—'}</td>;
      case 'email':
        return <td key={id} className="p-3 text-ink-700">{p.email ? <a href={`mailto:${p.email}`} className="hover:underline">{p.email}</a> : '—'}</td>;
      case 'title':
        return (
          <td key={id} className="p-3 text-ink-700">
            <InlineCell label="Title" display={p.title ?? '—'} raw={p.title} canEdit={editable} onSave={(v) => savePerson(p.id, { title: v })} />
          </td>
        );
      case 'source':
        return (
          <td key={id} className="p-3 text-ink-700">
            <InlineCell label="Source" kind="select" options={choices(sourceNames, p.source)} display={p.source ?? '—'} raw={p.source} canEdit={editable} onSave={(v) => savePerson(p.id, { source: v })} />
          </td>
        );
      case 'owner':
        return (
          <td key={id} className="whitespace-nowrap p-3 text-ink-700">
            <InlineCell label="Owner" kind="select" options={ownerOptions} display={ownerCell(p.owner_id)} raw={p.owner_id} canEdit={editable} onSave={(v) => handOver('contacts', p.id, v)} />
          </td>
        );
      case 'created':
        return <td key={id} className="whitespace-nowrap p-3 text-ink-700">{when(display, p.created_at, formatDate)}</td>;
      default:
        return customCell(id, p, fullName(p), editable, savePerson);
    }
  };
  /** One cell of the company list, by its column. */
  const companyCell = (id: string, c: Company): ReactNode => {
    const editable = !!c.can_edit && canEditCompanies;
    switch (id) {
      case 'gstin':
        return (
          <td key={id} className="whitespace-nowrap p-3 font-mono text-xs text-ink-700">
            <InlineCell label="GSTIN" display={c.gstin ?? '—'} raw={c.gstin} canEdit={editable} onSave={(v) => saveCompany(c.id, { gstin: v })} />
          </td>
        );
      case 'industry':
        return (
          <td key={id} className="p-3 text-ink-700">
            <InlineCell label="Industry" display={c.industry ?? '—'} raw={c.industry} canEdit={editable} onSave={(v) => saveCompany(c.id, { industry: v })} />
          </td>
        );
      case 'type':
        return (
          <td key={id} className="p-3 text-ink-700">
            <InlineCell label="Type" kind="select" options={choices(typeNames, c.company_type)} display={c.company_type ?? '—'} raw={c.company_type} canEdit={editable} onSave={(v) => saveCompany(c.id, { company_type: v })} />
          </td>
        );
      case 'size':
        return (
          <td key={id} className="whitespace-nowrap p-3 text-ink-700">
            <InlineCell label="Size" kind="select" options={choices(sizeNames, c.company_size)} display={c.company_size ?? '—'} raw={c.company_size} canEdit={editable} onSave={(v) => saveCompany(c.id, { company_size: v })} />
          </td>
        );
      case 'state':
        return <td key={id} className="p-3 text-ink-700">{c.state_code ?? '—'}</td>;
      case 'phone':
        return (
          <td key={id} className="whitespace-nowrap p-3 text-ink-700">
            <InlineCell label="Phone" kind="tel" display={c.phone ? formatPhone(c.phone) : '—'} raw={c.phone} canEdit={editable} onSave={(v) => saveCompany(c.id, { phone: v })} />
          </td>
        );
      case 'email':
        return (
          <td key={id} className="p-3 text-ink-700">
            <InlineCell label="Email" kind="email" display={c.email ? <a href={`mailto:${c.email}`} className="hover:underline">{c.email}</a> : '—'} raw={c.email} canEdit={editable} onSave={(v) => saveCompany(c.id, { email: v })} />
          </td>
        );
      case 'people':
        return <td key={id} className="p-3 text-ink-700">{c.contact_count}</td>;
      case 'owner':
        return (
          <td key={id} className="whitespace-nowrap p-3 text-ink-700">
            <InlineCell label="Owner" kind="select" options={ownerOptions} display={ownerCell(c.owner_id)} raw={c.owner_id} canEdit={editable} onSave={(v) => handOver('companies', c.id, v)} />
          </td>
        );
      case 'created':
        return <td key={id} className="whitespace-nowrap p-3 text-ink-700">{when(display, c.created_at, formatDate)}</td>;
      default:
        return customCell(id, c, c.name, editable, saveCompany);
    }
  };

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold">Contacts</h1>
          <p className="text-base text-ink-500">
            {(pdata?.all_count ?? 0).toLocaleString('en-IN')} people · {(odata?.all_count ?? 0).toLocaleString('en-IN')} companies
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <FindDuplicates key={`dup-${tab}`} kind={tab === 'people' ? 'contact' : 'company'} onMerged={changed} />
          {can(access, tab === 'people' ? 'contact' : 'company', 'import') && <Button onClick={() => setImportOpen(true)}>Import</Button>}
          {can(access, tab === 'people' ? 'contact' : 'company', 'export') && <ExportMenu onExport={exportList} disabled={total === 0} />}
          {can(access, 'company', 'add') && <Button onClick={() => setEditing({ type: 'company' })}>New company</Button>}
          {can(access, 'contact', 'add') && (
            <Button variant="primary" onClick={() => setEditing({ type: 'person' })}>
              New contact
            </Button>
          )}
        </div>
      </div>

      {notice && (
        <p role={notice.ok ? 'status' : 'alert'} className={cn('flex justify-between rounded-lg border p-3 text-base', notice.ok ? 'border-success-line bg-success-subtle' : 'border-danger-line bg-danger-faint text-danger-strong')}>
          {notice.text}
          <button type="button" aria-label="Dismiss" onClick={() => setNotice(null)} className="px-2">
            ×
          </button>
        </p>
      )}

      {openFailed && !selected && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-danger-line bg-danger-faint p-3 text-base text-danger-strong">
          <span>We couldn&apos;t open that {openFailed.target.type === 'person' ? 'contact' : 'company'}. {openFailed.text}</span>
          <span className="flex gap-2">
            <Button size="sm" onClick={() => setSelected({ ...openFailed.target })}>Try again</Button>
            <Button size="sm" onClick={() => setOpenFailed(null)}>Close</Button>
          </span>
        </div>
      )}

      <Tabs
        tabs={[
          { id: 'people', label: 'People', count: pdata?.all_count ?? 0 },
          { id: 'companies', label: 'Companies', count: odata?.all_count ?? 0 },
        ]}
        value={tab}
        onChange={(id) => switchTab(id as Tab)}
        label="Contact views"
        idPrefix="contacts"
      />

      <div className="flex flex-wrap items-center gap-2">
        <SavedViewsBar
          key={tab}
          entity={tab === 'people' ? 'contacts' : 'companies'}
          current={{ filters: { search: query, owner, sort: sort === 'name' && dir === 'asc' ? '' : sort, dir: sort === 'name' && dir === 'asc' ? '' : dir, ...custom }, columns, layout: 'list' }}
          columns={allColumns}
          defaultColumns={USUAL[tab]}
          onApply={applyView}
          onColumns={(c) => setColumnsOf((all) => ({ ...all, [tab]: c }))}
        />
        <input type="search" aria-label="Search" placeholder={tab === 'people' ? 'Search name, phone, email, company' : 'Search name, GSTIN, phone, email'} value={query} onChange={(e) => { setQuery(e.target.value); setPage(0); }} className={cn(fieldBase, 'w-80')} />
        <select aria-label="Owner" className={cn(fieldBase, 'w-48')} value={owner} onChange={(e) => { setOwner(e.target.value); setPage(0); }}>
          <option value="any">Owner: anyone</option>
          <option value="none">No owner</option>
          {activePeople(team).map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <CustomFilters key={`custom-${tab}`} fields={fields ?? []} value={custom} onChange={(v) => { setCustom(v); setPage(0); }} />
        {filtersOn && <Button onClick={resetFilters}>Clear filters</Button>}
      </div>

      {pageTicked.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-ink p-2 text-sm text-white">
          <span className="px-2">{allMatching ? `All ${total.toLocaleString('en-IN')} matching selected` : `${pageTicked.length} selected`}</span>
          {!allMatching && total > pageTicked.length && pageTicked.length === rows.length && (
            <Button size="sm" onClick={() => setAllMatching(true)}>
              Select all {total.toLocaleString('en-IN')} matching
            </Button>
          )}
          <Button size="sm" onClick={() => { setBulk('assign'); setBulkOwner(''); }}>Hand over to…</Button>
          <Button size="sm" onClick={() => setTaskFor(true)}>Create task…</Button>
          <Button size="sm" onClick={() => setWatchFor(true)}>Observers…</Button>
          {!allMatching && <MergeButton kind={tab === 'people' ? 'contact' : 'company'} ids={pageTicked} onMerged={(m) => { setTicked(new Set()); changed(m); }} />}
          <Button size="sm" onClick={() => void setVisible(true)}>Visible to everyone</Button>
          <Button size="sm" onClick={() => void setVisible(false)}>Hide from others</Button>
          <Button size="sm" onClick={() => setBulk('delete')}>Delete</Button>
          {pageTicked.length === 1 && !allMatching && can(access, 'quote', 'add') && (
            <Link href={`/invoices?new=quote&${tab === 'people' ? 'contact' : 'company'}=${pageTicked[0]}`} className="inline-flex h-8 items-center rounded-md border border-line bg-surface px-3 text-sm font-medium text-ink hover:bg-surface-subtle">
              New quote
            </Link>
          )}
          {pageTicked.length === 1 && !allMatching && can(access, 'invoice', 'add') && (
            <Link href={`/invoices?new=invoice&${tab === 'people' ? 'contact' : 'company'}=${pageTicked[0]}`} className="inline-flex h-8 items-center rounded-md border border-line bg-surface px-3 text-sm font-medium text-ink hover:bg-surface-subtle">
              New invoice
            </Link>
          )}
          <Button size="sm" onClick={() => { setTicked(new Set()); setAllMatching(false); }}>Clear selection</Button>
          {bulk && (
            <span className="flex flex-wrap items-center gap-2 rounded-md bg-surface p-1 text-ink">
              {bulk === 'assign' && (
                <select aria-label="Hand over to" className={cn(fieldBase, 'h-8')} value={bulkOwner} onChange={(e) => setBulkOwner(e.target.value)}>
                  <option value="">Nobody (no owner)</option>
                  {activePeople(team).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              )}
              {bulk === 'delete' && <span className="px-1 text-danger-text">Delete {bulkCount.toLocaleString('en-IN')}? They move to the recycle bin for 30 days.</span>}
              <Button size="sm" variant={bulk === 'delete' ? 'danger' : 'primary'} loading={bulkBusy} onClick={() => void runBulk()}>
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
          Loading contacts…
        </div>
      ) : error ? (
        <ErrorState error={error} what="contacts" onRetry={() => { void load(); loadTeam(); }} />
      ) : allCount === 0 ? (
        <StateBox
          title={tab === 'people' ? 'No contacts yet' : 'No companies yet'}
          action={
            <span className="flex gap-2">
              {can(access, tab === 'people' ? 'contact' : 'company', 'add') && (
                <Button variant="primary" onClick={() => setEditing({ type: tab === 'people' ? 'person' : 'company' })}>
                  {tab === 'people' ? 'New contact' : 'New company'}
                </Button>
              )}
              {can(access, tab === 'people' ? 'contact' : 'company', 'import') && <Button onClick={() => setImportOpen(true)}>Import a sheet</Button>}
            </span>
          }
        >
          Contacts also appear here when you convert a lead.
        </StateBox>
      ) : total === 0 ? (
        <StateBox title="Nothing matches" action={<Button onClick={resetFilters}>Clear filters</Button>}>
          Try a different search or fewer filters.
        </StateBox>
      ) : (
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
          <div className="min-w-0 flex-1">
            <div className="overflow-x-auto rounded-lg border border-line bg-surface">
              <table className="w-full text-sm">
                <thead className="bg-surface-subtle text-ink-500">
                  <tr>
                    <th className="w-8 p-3">
                      <input
                        type="checkbox"
                        aria-label="Select all on this page"
                        checked={rows.length > 0 && pageTicked.length === rows.length}
                        onChange={(e) => setTicked(e.target.checked ? new Set(ids) : new Set())}
                      />
                    </th>
                    <SortHead id="name" label={tab === 'people' ? 'Name' : 'Company'} sort={sort} dir={dir} onSort={sortBy} />
                    {shown.map(heading)}
                    <th scope="col" className="w-10 p-3">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {tab === 'people'
                    ? (pdata?.contacts ?? []).map((p) => (
                        <tr key={p.id} className={cn('hover:bg-surface-subtle', selected?.id === p.id && 'bg-surface-subtle')}>
                          <td className="p-3">
                            <input type="checkbox" aria-label={`Select ${fullName(p)}`} checked={ticked.has(p.id)} onChange={(e) => setTicked((s) => { const n = new Set(s); if (e.target.checked) n.add(p.id); else n.delete(p.id); return n; })} />
                          </td>
                          <td className="whitespace-nowrap p-3">
                            <button type="button" className="flex items-center gap-2 text-left" onClick={() => setSelected({ type: 'person', id: p.id })}>
                              <Avatar size="sm" initials={initials(p)} tone="info" />
                              <span className="font-medium text-ink hover:underline">{fullName(p)}</span>
                            </button>
                          </td>
                          {shown.map((c) => personCell(c.id, p))}
                          <td className="p-1">
                            <RowMenu
                              name={fullName(p)}
                              actions={[
                                { label: 'Open', onSelect: () => setSelected({ type: 'person', id: p.id }) },
                                ...(can(access, 'contact', 'delete') ? [{ label: 'Delete', danger: true, onSelect: () => void deleteRow(p.id, fullName(p)) }] : []),
                              ]}
                            />
                          </td>
                        </tr>
                      ))
                    : (odata?.companies ?? []).map((c) => (
                        <tr key={c.id} className={cn('hover:bg-surface-subtle', selected?.id === c.id && 'bg-surface-subtle')}>
                          <td className="p-3">
                            <input type="checkbox" aria-label={`Select ${c.name}`} checked={ticked.has(c.id)} onChange={(e) => setTicked((s) => { const n = new Set(s); if (e.target.checked) n.add(c.id); else n.delete(c.id); return n; })} />
                          </td>
                          <td className="p-3">
                            <button type="button" className="font-medium text-ink hover:underline" onClick={() => setSelected({ type: 'company', id: c.id })}>
                              {c.name}
                            </button>
                          </td>
                          {shown.map((col) => companyCell(col.id, c))}
                          <td className="p-1">
                            <RowMenu
                              name={c.name}
                              actions={[
                                { label: 'Open', onSelect: () => setSelected({ type: 'company', id: c.id }) },
                                ...(can(access, 'company', 'delete') ? [{ label: 'Delete', danger: true, onSelect: () => void deleteRow(c.id, c.name) }] : []),
                              ]}
                            />
                          </td>
                        </tr>
                      ))}
                </tbody>
              </table>
            </div>
            {pages > 1 && (
              <div className="mt-2 flex items-center justify-between text-sm">
                <p className="text-ink-500">
                  {safePage * PAGE + 1}–{Math.min((safePage + 1) * PAGE, total)} of {total.toLocaleString('en-IN')}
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
            )}
          </div>
          {selected && (selPerson || selCompany) && (
            <DetailPanel
              person={selPerson}
              company={selCompany}
              colleagues={colleagues}
              onEdit={(type, id) => setEditing({ type, id })}
              onAddPerson={(companyId) => setEditing({ type: 'person', companyId })}
              onSelect={(type, id) => setSelected({ type, id })}
              onClose={() => setSelected(null)}
              onDeleted={(msg) => {
                setSelected(null);
                changed(msg);
              }}
              onError={(text) => setNotice({ ok: false, text })}
            />
          )}
        </div>
      )}

      {editing?.type === 'person' && (
        <ContactForm
          contact={editing.id ? (selPerson?.id === editing.id ? selPerson : undefined) : undefined}
          companyId={editing.companyId}
          onClose={() => setEditing(null)}
          onSaved={(c, isNew) => {
            setEditing(null);
            setSelected({ type: 'person', id: c.id });
            changed(isNew ? `${fullName(c)} added.` : 'Contact saved.');
          }}
        />
      )}
      {editing?.type === 'company' && (
        <CompanyForm
          company={editing.id ? (selCompany?.id === editing.id ? selCompany : undefined) : undefined}
          onClose={() => setEditing(null)}
          onSaved={(c, isNew) => {
            setEditing(null);
            switchTab('companies');
            setSelected({ type: 'company', id: c.id });
            changed(isNew ? `${c.name} added.` : 'Company saved.');
          }}
        />
      )}
      {watchFor && (
        <BulkObserversDialog
          path={tab === 'people' ? '/contacts/bulk' : '/companies/bulk'}
          target={allMatching ? { filter: Object.fromEntries(new URLSearchParams(filterQs)) } : { ids: pageTicked }}
          count={bulkCount}
          nouns={tab === 'people' ? ['contact', 'contacts'] : ['company', 'companies']}
          people={team}
          onClose={() => setWatchFor(false)}
          onDone={(msg) => {
            setWatchFor(false);
            setTicked(new Set());
            setAllMatching(false);
            setNotice({ ok: true, text: msg });
          }}
        />
      )}
      {taskFor && (
        <BulkTaskDialog
          kind={tab === 'people' ? 'contacts' : 'companies'}
          target={allMatching ? { filter: Object.fromEntries(new URLSearchParams(filterQs)) } : { ids: pageTicked }}
          count={bulkCount}
          people={team}
          onClose={() => setTaskFor(false)}
          onDone={(msg) => {
            setTaskFor(false);
            setTicked(new Set());
            setAllMatching(false);
            setNotice({ ok: true, text: msg });
          }}
        />
      )}
      {importOpen && tab === 'people' && <ImportContacts onClose={() => setImportOpen(false)} onAdded={changed} />}
      {importOpen && tab !== 'people' && <ImportCompanies onClose={() => setImportOpen(false)} onAdded={changed} />}
    </div>
  );
}

function DetailPanel({
  person,
  company,
  colleagues,
  onEdit,
  onAddPerson,
  onSelect,
  onClose,
  onDeleted,
  onError,
}: {
  person?: Contact;
  company?: Company;
  colleagues: Contact[];
  onEdit: (type: 'person' | 'company', id: string) => void;
  onAddPerson: (companyId: string) => void;
  onSelect: (type: 'person' | 'company', id: string) => void;
  onClose: () => void;
  onDeleted: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  const router = useRouter();
  const access = useAccess();
  const [busy, setBusy] = useState(false);
  const mayEdit = can(access, person ? 'contact' : 'company', 'edit');
  const email = person ? person.email : company?.email;
  const wa = waNumber(person?.phone ?? person?.phone_normalized ?? company?.phone);

  const creatingDeal = useRef(false);
  const createDeal = async () => {
    // A double click must not create two deals.
    if (!person || creatingDeal.current) return;
    creatingDeal.current = true;
    setBusy(true);
    try {
      const pipelines = await api<{ id: string; is_default: boolean }[]>('/deals/pipelines');
      if (!pipelines[0]) throw new Error('No sales pipeline exists yet');
      const deal = await api<{ id: string }>('/deals', {
        method: 'POST',
        body: { name: `Deal with ${company?.name ?? fullName(person)}`, pipeline_id: (pipelines.find((p) => p.is_default) ?? pipelines[0]).id, contact_id: person.id },
      });
      router.push(`/deals/${deal.id}`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not create the deal');
      setBusy(false);
    }
  };

  const del = async () => {
    const what = person ? fullName(person) : company!.name;
    if (!(await confirmAction(`Delete ${what}?${!person && company?.contact_count ? ' Its people stay, but lose the link until you restore it.' : ''} It moves to the recycle bin for 30 days.`))) return;
    try {
      await api(person ? `/contacts/${person.id}` : `/companies/${company!.id}`, { method: 'DELETE' });
      onDeleted(`${what} deleted.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not delete');
    }
  };

  return (
    <aside className="flex w-full flex-col gap-3 rounded-lg border border-line bg-surface p-4 lg:w-80" aria-label="Details">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="text-md font-semibold">{person ? fullName(person) : company?.name}</h2>
          <p className="text-sm text-ink-500">{person ? [person.title, company?.name].filter(Boolean).join(' · ') || 'Contact' : company?.industry ?? 'Company'}</p>
        </div>
        <Button size="sm" onClick={onClose} aria-label="Close details">
          ×
        </Button>
      </div>
      <div className="flex flex-wrap gap-2">
        {wa && (
          <>
            <a className="inline-flex h-8 items-center rounded-md border border-line px-2 text-sm font-medium hover:bg-surface-subtle" href={`https://wa.me/${wa}`} target="_blank" rel="noreferrer">
              WhatsApp
            </a>
            <a className="inline-flex h-8 items-center rounded-md border border-line px-2 text-sm font-medium hover:bg-surface-subtle" href={`tel:+${wa}`}>
              Call
            </a>
          </>
        )}
        {email && (
          <a className="inline-flex h-8 items-center rounded-md border border-line px-2 text-sm font-medium hover:bg-surface-subtle" href={`mailto:${email}`}>
            Email
          </a>
        )}
        {mayEdit && (
          <Button size="sm" onClick={() => onEdit(person ? 'person' : 'company', (person ?? company)!.id)}>
            Edit
          </Button>
        )}
      </div>
      <Observers key={`o-${(person ?? company)!.id}`} kind={person ? 'contact' : 'company'} id={(person ?? company)!.id} canEdit={mayEdit} />
      <dl className="flex flex-col gap-2 text-sm">
        <Points kind="email" list={person ? pointsOf(person.emails, person.email) : pointsOf(company?.emails, company?.email)} />
        <Points kind="phone" list={person ? pointsOf(person.phones, person.phone || person.phone_normalized) : pointsOf(company?.phones, company?.phone)} />
        {company?.gstin && <Item label="GSTIN" value={company.gstin} mono />}
        {company?.pan && <Item label="PAN" value={company.pan} mono />}
        <ClientDetailsList kind={person ? 'contact' : 'company'} value={(person ?? company)!} />
        <ClientDetailSetsList sets={(person ?? company)!.detail_sets ?? []} />
        {company?.website && <Item label="Website" value={company.website} />}
        {(person?.billing_address || company?.billing_address) && <Item label="Billing address" value={(person?.billing_address || company?.billing_address)!} />}
        {(person?.shipping_address || company?.shipping_address) && <Item label="Shipping address" value={(person?.shipping_address || company?.shipping_address)!} />}
      </dl>
      <Boxes key={(person ?? company)!.id} entity={person ? 'contact' : 'company'} boxes={{
      people: company && (
        <div>
          <p className="mb-1 text-sm font-semibold">{person ? `Others at ${company.name}` : 'People'}</p>
          {colleagues.length === 0 ? (
            <p className="text-sm text-ink-500">No one else yet.</p>
          ) : (
            <ul className="flex flex-col gap-1 text-sm">
              {colleagues.map((c) => (
                <li key={c.id} className="flex justify-between">
                  <button type="button" className="text-primary hover:underline" onClick={() => onSelect('person', c.id)}>
                    {fullName(c)}
                  </button>
                  <span className="text-ink-500">{c.title ?? ''}</span>
                </li>
              ))}
            </ul>
          )}
          {can(access, 'contact', 'add') && (
            <Button size="sm" className="mt-2" onClick={() => onAddPerson(company.id)}>
              + Add person
            </Button>
          )}
          {person && (
            <button type="button" className="mt-2 block text-sm text-primary hover:underline" onClick={() => onSelect('company', company.id)}>
              Open {company.name}
            </button>
          )}
        </div>
      ),
      activities: <Activities key={`a-${(person ?? company)!.id}`} type={person ? 'contact' : 'company'} id={(person ?? company)!.id} canEdit={can(access, person ? 'contact' : 'company', 'edit')} />,
      history: <RecordTimeline key={`t-${(person ?? company)!.id}`} type={person ? 'contact' : 'company'} id={(person ?? company)!.id} canEdit={can(access, person ? 'contact' : 'company', 'edit')} refreshKey={JSON.stringify(person ?? company)} />,
      related: <Related key={person ? `p-${person.id}` : `c-${company?.id}`} kind={person ? 'contacts' : 'companies'} id={(person ?? company)!.id} />,
      linked: <LinkedItems key={`li-${(person ?? company)!.id}`} kind={person ? 'contact' : 'company'} id={(person ?? company)!.id} />,
      workflows: <WorkflowPanel key={`w-${(person ?? company)!.id}`} type={person ? 'contact' : 'company'} id={(person ?? company)!.id} refreshKey={JSON.stringify(person ?? company)} />,
      }} />
      {company && !person && (
        <div className="flex flex-col gap-2 border-t border-line pt-3">
          <Link
            href={`/invoices?new=invoice&company=${company.id}`}
            className="inline-flex h-8 items-center justify-center rounded-md bg-ink px-3 text-sm font-medium text-white hover:bg-ink-800"
          >
            New invoice
          </Link>
          <Link href={`/invoices?new=quote&company=${company.id}`} className="text-center text-sm text-primary hover:underline">
            New quote
          </Link>
        </div>
      )}
      {person && (
        <div className="flex flex-col gap-2 border-t border-line pt-3">
          <Button size="sm" disabled={busy} onClick={() => void createDeal()}>
            Create deal
          </Button>
          <Link
            href={`/invoices?new=invoice&contact=${person.id}`}
            className="inline-flex h-8 items-center justify-center rounded-md bg-ink px-3 text-sm font-medium text-white hover:bg-ink-800"
          >
            New invoice
          </Link>
          <Link href={`/invoices?new=quote&contact=${person.id}`} className="text-center text-sm text-primary hover:underline">
            New quote
          </Link>
        </div>
      )}
      {can(access, person ? 'contact' : 'company', 'delete') && (
        <button type="button" onClick={() => void del()} className="self-start text-sm text-danger-text hover:underline">
          Delete {person ? 'contact' : 'company'}
        </button>
      )}
    </aside>
  );
}

const POINT_KIND: Record<Point['type'], string> = { work: 'Work', mobile: 'Mobile', home: 'Home', other: 'Other' };

/** Every phone or email of a record with what kind it is, the primary one first (CRM-28). */
function Points({ kind, list }: { kind: 'phone' | 'email'; list: Point[] }) {
  if (!list.length) return null;
  return (
    <div>
      <dt className="text-xs text-ink-500">{kind === 'phone' ? 'Phone' : 'Email'}</dt>
      {list.map((p, i) => (
        <dd key={i} className="break-words text-ink">
          <a className="hover:underline" href={kind === 'phone' ? `tel:${p.value.replace(/[^\d+]/g, '')}` : `mailto:${p.value}`}>
            {kind === 'phone' ? formatPhone(p.value) : p.value}
          </a>
          <span className="text-xs text-ink-500"> {POINT_KIND[p.type] ?? 'Other'}</span>
        </dd>
      ))}
    </div>
  );
}

function Item({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div>
      <dt className="text-xs text-ink-500">{label}</dt>
      <dd className={cn('whitespace-pre-wrap break-words text-ink', mono && 'font-mono')}>{value}</dd>
    </div>
  );
}

function ContactForm({
  contact,
  companyId,
  onClose,
  onSaved,
}: {
  contact?: Contact;
  companyId?: string;
  onClose: () => void;
  onSaved: (c: Contact, isNew: boolean) => void;
}) {
  const [f, setF] = useState({
    first_name: contact?.first_name ?? '',
    last_name: contact?.last_name ?? '',
    company_id: contact?.company_id ?? companyId ?? '',
    include_in_export: contact?.include_in_export ?? true,
    title: contact?.title ?? '',
    phones: pointsOf(contact?.phones, contact?.phone ?? contact?.phone_normalized) as Point[],
    emails: pointsOf(contact?.emails, contact?.email) as Point[],
    source: contact?.source ?? '',
    source_description: contact?.source_description ?? '',
    visible_to_all: contact?.visible_to_all ?? true,
    custom: (contact?.custom ?? {}) as Record<string, unknown>,
    billing_address: contact?.billing_address ?? '',
    shipping_address: contact?.shipping_address ?? '',
    contact_type: contact?.contact_type ?? '',
    salutation: contact?.salutation ?? '',
  });
  // The company shown in the field: the contact's own, or the one a "new person" started from.
  const [company, setCompany] = useState<{ id: string; name: string } | null>(contact?.company_id ? { id: contact.company_id, name: contact.company_name ?? 'Company' } : null);
  useEffect(() => {
    if (!companyId || contact) return;
    api<Company>(`/companies/${companyId}`).then((c) => setCompany({ id: c.id, name: c.name })).catch(() => undefined);
  }, [companyId, contact]);
  const [legal, setLegal] = useState<ClientDetails | null>(contact ? { detail_template_id: contact.detail_template_id ?? null, details: contact.details ?? {} } : null);
  const [sets, setSets] = useState<DetailSet[]>(contact?.detail_sets ?? []);
  const [error, setError] = useState('');
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  // One save at a time: a double click must not create two records.
  const [, once] = useOnce();
  // What was found for the numbers and emails last checked; changing them checks again.
  const [dups, setDups] = useState<{ for: string; seen: Contact[]; hidden: HiddenMatch[] } | null>(null);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      // New people: show who already has this phone or email before adding another.
      const phones = cleanPointList(f.phones).map((p) => p.value);
      const emails = cleanPointList(f.emails).map((p) => p.value);
      // Every phone and email counts, not only the first (CRM-28).
      const q = new URLSearchParams({ phones: phones.join(','), emails: emails.join(',') }).toString();
      if (!contact && dups?.for !== q && (phones.length || emails.length)) {
        const found = await api<{ duplicates: Contact[]; hidden?: HiddenMatch[] }>(`/contacts/check-duplicates?${q}`);
        const next = { for: q, seen: found.duplicates, hidden: found.hidden ?? [] };
        setDups(next);
        setError('');
        if (next.seen.length || next.hidden.length) return;
      }
      const body = { ...f, ...legal, detail_sets: sets, phones: cleanPointList(f.phones), emails: cleanPointList(f.emails), custom: f.custom, company_id: f.company_id || null };
      const saved = contact
        ? await api<Contact>(`/contacts/${contact.id}`, { method: 'PUT', body })
        : await api<Contact>('/contacts', { method: 'POST', body });
      onSaved(saved, !contact);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
    }
  };
  const cust = useCustomFieldNodes('contact', f.custom, (custom) => setF({ ...f, custom }));
  return (
    <Modal title={contact ? 'Edit contact' : 'New contact'} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void once(async () => save(e)); }} className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="md:col-span-2">
          <LayoutFields
            entity="contact"
            customNodes={cust.nodes}
            mustShow={cust.mustShow}
            nodes={{
              salutation: { node: <Labeled label="Salutation"><ListSelect list="salutation" value={f.salutation} onChange={(v) => setF({ ...f, salutation: v })} empty="None" className="w-full" /></Labeled> },
              contact_type: { node: <Labeled label="Contact type"><ListSelect list="contact_type" value={f.contact_type} onChange={(v) => setF({ ...f, contact_type: v })} empty="Not set" className="w-full" /></Labeled> },
              first_name: { node: <Labeled label="First name"><input autoFocus required className={fieldClass} value={f.first_name} onChange={set('first_name')} /></Labeled> },
              last_name: { node: <Labeled label="Last name"><input className={fieldClass} value={f.last_name} onChange={set('last_name')} /></Labeled> },
              company_id: {
                node: (
                  // Not a <label>: a click inside a label is passed to its first button, which is the chip's remove button once a company is chosen.
                  <div role="group" aria-label="Company" className="flex flex-col gap-1">
                    <span className="text-sm font-medium text-ink-700">Company</span>
                    <CompanySelect value={company} onChange={(c) => { setCompany(c); setF((cur) => ({ ...cur, company_id: c?.id ?? '' })); }} />
                  </div>
                ),
              },
              title: { node: <Labeled label="Job title"><input className={fieldClass} value={f.title} onChange={set('title')} /></Labeled> },
              phones: { node: <PointsField kind="phone" value={f.phones} onChange={(phones) => setF({ ...f, phones })} /> },
              emails: { node: <PointsField kind="email" value={f.emails} onChange={(emails) => setF({ ...f, emails })} /> },
              source: { node: <Labeled label="Source"><ListSelect list="source" value={f.source} onChange={(v) => setF({ ...f, source: v })} empty="Not set" className="w-full" /></Labeled> },
              source_description: { node: <Labeled label="Source description"><input className={fieldClass} value={f.source_description} onChange={set('source_description')} placeholder="Which campaign, who referred them…" /></Labeled> },
              billing_address: { wide: true, node: <Labeled label="Billing address"><textarea className="min-h-16 rounded-md border border-line bg-surface px-3 py-2 text-base" value={f.billing_address} onChange={set('billing_address')} /></Labeled> },
              shipping_address: { wide: true, node: <Labeled label="Shipping address"><textarea className="min-h-16 rounded-md border border-line bg-surface px-3 py-2 text-base" value={f.shipping_address} onChange={set('shipping_address')} /></Labeled> },
              visible_to_all: {
                wide: true,
                node: (
                  <label className="flex items-center gap-2 text-base">
                    <input type="checkbox" checked={f.visible_to_all} onChange={(e) => setF({ ...f, visible_to_all: e.target.checked })} />
                    Visible to everyone in the company
                  </label>
                ),
              },
            }}
          />
        </div>
        <div className="md:col-span-2">
          <ClientDetailsFields kind="contact" isNew={!contact} value={legal} onChange={setLegal} />
        </div>
        <div className="md:col-span-2">
          <ClientDetailSets value={sets} onChange={setSets} />
        </div>
        <label className="flex items-center gap-2 text-base md:col-span-2">
          <input type="checkbox" checked={f.include_in_export} onChange={(e) => setF({ ...f, include_in_export: e.target.checked })} />
          Include in exports
        </label>
        {dups && (
          <DuplicateWarning what="person" by="phone or email" hidden={dups.hidden} items={dups.seen.map((d) => ({ id: d.id, label: fullName(d), detail: [d.phone ?? d.phone_normalized, d.email, d.company_name].filter(Boolean).join(' · '), href: `/contacts?open=${d.id}` }))} />
        )}
        {error && <p role="alert" className="text-sm text-danger-text md:col-span-2">{error}</p>}
        <div className="flex justify-end md:col-span-2">
          <Button type="submit" variant="primary">
            {dups && dups.seen.length + dups.hidden.length > 0 ? 'Save anyway' : 'Save'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function CompanyForm({ company, onClose, onSaved }: { company?: Company; onClose: () => void; onSaved: (c: Company, isNew: boolean) => void }) {
  const [f, setF] = useState({
    name: company?.name ?? '',
    gstin: company?.gstin ?? '',
    pan: company?.pan ?? '',
    industry: company?.industry ?? '',
    company_type: company?.company_type ?? '',
    company_size: company?.company_size ?? '',
    phones: pointsOf(company?.phones, company?.phone) as Point[],
    emails: pointsOf(company?.emails, company?.email) as Point[],
    website: company?.website ?? '',
    employee_count: company?.employee_count?.toString() ?? '',
    billing_address: company?.billing_address ?? '',
    shipping_address: company?.shipping_address ?? '',
    include_in_export: company?.include_in_export ?? true,
    custom: (company?.custom ?? {}) as Record<string, unknown>,
  });
  const [legal, setLegal] = useState<ClientDetails | null>(company ? { detail_template_id: company.detail_template_id ?? null, details: company.details ?? {} } : null);
  const [sets, setSets] = useState<DetailSet[]>(company?.detail_sets ?? []);
  const [error, setError] = useState('');
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  // One save at a time: a double click must not create two records.
  const [, once] = useOnce();
  // What was found for the details last checked; changing them checks again.
  const [dups, setDups] = useState<{ for: string; seen: Company[]; hidden: HiddenMatch[] } | null>(null);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const phones = cleanPointList(f.phones);
      const emails = cleanPointList(f.emails);
      // New companies: the same GSTIN, name, phone or email is probably the same business.
      const q = new URLSearchParams({ name: f.name.trim(), gstin: f.gstin.trim(), phones: phones.map((p) => p.value).join(','), emails: emails.map((p) => p.value).join(',') }).toString();
      if (!company && dups?.for !== q) {
        const found = await api<{ duplicates: Company[]; hidden?: HiddenMatch[] }>(`/companies/check-duplicates?${q}`);
        const next = { for: q, seen: found.duplicates, hidden: found.hidden ?? [] };
        setDups(next);
        setError('');
        if (next.seen.length || next.hidden.length) return;
      }
      const body = { ...f, ...legal, detail_sets: sets, phones, emails, employee_count: f.employee_count ? Number(f.employee_count) : null, pan: f.gstin ? undefined : f.pan, custom: f.custom };
      const saved = company
        ? await api<Company>(`/companies/${company.id}`, { method: 'PUT', body })
        : await api<Company>('/companies', { method: 'POST', body });
      onSaved(saved, !company);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
    }
  };
  const cust = useCustomFieldNodes('company', f.custom, (custom) => setF({ ...f, custom }));
  return (
    <Modal title={company ? 'Edit company' : 'New company'} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void once(async () => save(e)); }} className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="md:col-span-2">
          <LayoutFields
            entity="company"
            customNodes={cust.nodes}
            mustShow={cust.mustShow}
            nodes={{
              name: { wide: true, node: <Labeled label="Company name"><input autoFocus required className={fieldClass} value={f.name} onChange={set('name')} /></Labeled> },
              gstin: { node: <Labeled label="GSTIN (fills the state and PAN)"><input className={cn(fieldClass, 'uppercase')} value={f.gstin} onChange={set('gstin')} maxLength={15} placeholder="27AAPFU0939F1ZV" /></Labeled> },
              pan: { node: <Labeled label="PAN"><input className={cn(fieldClass, 'uppercase')} value={f.gstin ? f.gstin.slice(2, 12) : f.pan} onChange={set('pan')} disabled={!!f.gstin} maxLength={10} /></Labeled> },
              company_type: { node: <Labeled label="Company type"><ListSelect list="company_type" value={f.company_type} onChange={(v) => setF({ ...f, company_type: v })} empty="Not set" className="w-full" /></Labeled> },
              industry: { node: <Labeled label="Industry"><ListSelect list="industry" value={f.industry} onChange={(v) => setF({ ...f, industry: v })} empty="Not set" className="w-full" /></Labeled> },
              company_size: { node: <Labeled label="Company size"><ListSelect list="company_size" value={f.company_size} onChange={(v) => setF({ ...f, company_size: v })} empty="Not set" className="w-full" /></Labeled> },
              phones: { node: <PointsField kind="phone" value={f.phones} onChange={(phones) => setF({ ...f, phones })} /> },
              emails: { node: <PointsField kind="email" value={f.emails} onChange={(emails) => setF({ ...f, emails })} /> },
              website: { node: <Labeled label="Website"><input className={fieldClass} value={f.website} onChange={set('website')} /></Labeled> },
              employee_count: { node: <Labeled label="Employees"><input inputMode="numeric" className={fieldClass} value={f.employee_count} onChange={set('employee_count')} /></Labeled> },
              billing_address: { wide: true, node: <Labeled label="Billing address"><textarea className="min-h-16 rounded-md border border-line bg-surface px-3 py-2 text-base" value={f.billing_address} onChange={set('billing_address')} /></Labeled> },
              shipping_address: { wide: true, node: <Labeled label="Shipping address"><textarea className="min-h-16 rounded-md border border-line bg-surface px-3 py-2 text-base" value={f.shipping_address} onChange={set('shipping_address')} /></Labeled> },
            }}
          />
        </div>
        <div className="md:col-span-2">
          <ClientDetailsFields kind="company" isNew={!company} value={legal} onChange={setLegal} />
        </div>
        <div className="md:col-span-2">
          <ClientDetailSets value={sets} onChange={setSets} />
        </div>
        <label className="flex items-center gap-2 text-base md:col-span-2">
          <input type="checkbox" checked={f.include_in_export} onChange={(e) => setF({ ...f, include_in_export: e.target.checked })} />
          Include in exports
        </label>
        {dups && (
          <DuplicateWarning what="company" by="name, GSTIN, phone or email" hidden={dups.hidden} items={dups.seen.map((d) => ({ id: d.id, label: d.name, detail: [d.gstin, d.phone, d.email].filter(Boolean).join(' · '), href: `/contacts?company=${d.id}` }))} />
        )}
        {error && <p role="alert" className="text-sm text-danger-text md:col-span-2">{error}</p>}
        <div className="flex justify-end md:col-span-2">
          <Button type="submit" variant="primary">
            {dups && dups.seen.length + dups.hidden.length > 0 ? 'Save anyway' : 'Save'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** A record outside the person's role that matches: they learn that it exists and who has it, and nothing on it. */
interface HiddenMatch {
  id: string;
  owner_name: string | null;
}

/** Shown before saving a new record that looks like one already in the CRM. */
function DuplicateWarning({ what, by, items, hidden }: { what: string; by: string; items: { id: string; label: string; detail: string; href: string }[]; hidden: HiddenMatch[] }) {
  if (!items.length && !hidden.length) return null;
  return (
    <div role="alert" className="rounded-md border border-warning-line bg-warning-faint p-3 text-sm md:col-span-2">
      <p className="font-medium text-warning-strong">This {what} may already be in your CRM:</p>
      <ul>
        {items.map((i) => (
          <li key={i.id}>
            <a className="text-primary hover:underline" href={i.href}>
              {i.label}
            </a>
            {i.detail && <span className="text-ink-500"> · {i.detail}</span>}
          </li>
        ))}
        {hidden.map((h) => (
          <li key={h.id}>
            A {what} with this {by} exists, {h.owner_name ? `owned by ${h.owner_name}` : 'without an owner'}. Your role does not show it.
          </li>
        ))}
      </ul>
      <p className="text-ink-500">{items.length ? 'Open the existing one' : hidden.some((h) => h.owner_name) ? 'Ask the owner first' : 'Ask an admin first'}, or save to add a new {what} anyway.</p>
    </div>
  );
}

interface RelatedDeal {
  id: string;
  name: string;
  value: number | null;
  status: 'open' | 'won' | 'lost';
  stage_name: string | null;
}
interface RelatedInvoice {
  id: string;
  invoice_number: string | null;
  invoice_type: string;
  status: string;
  total_in_paise: number | null;
}
interface RelatedData {
  deals: RelatedDeal[];
  invoices: RelatedInvoice[];
  tasks?: { id: string; number: number; title: string; status: string }[];
  from_lead?: { id: string; name: string; source: string | null; converted_at: string | null } | null;
  /** Leads naming this record as their client (repeat leads), and a company's people. Only what the person may see. */
  leads?: { id: string; name: string; status: string }[];
  contacts?: { id: string; first_name: string; last_name: string | null; title: string | null }[];
}

const inr = (paise: number | null) =>
  new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format((paise ?? 0) / 100);

/** The Dependencies panel: everything linked to a person or company: deals, quotes, invoices, leads, tasks, a company's people, and the lead it came from. */
function Related({ kind, id }: { kind: 'contacts' | 'companies'; id: string }) {
  const [data, setData] = useState<RelatedData | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    api<RelatedData>(`/${kind}/${id}/related`).then(setData).catch(() => setFailed(true));
  }, [kind, id]);
  if (failed) return <p className="text-sm text-danger-text">Could not load linked deals and invoices.</p>;
  if (!data) return <p role="status" className="text-sm text-ink-500">Loading deals and invoices…</p>;
  const open = data.deals.filter((d) => d.status === 'open');
  return (
    <div className="flex flex-col gap-3 border-t border-line pt-3 text-sm">
      <div>
        <p className="mb-1 font-semibold">
          Deals {data.deals.length > 0 && <span className="font-normal text-ink-500">· {open.length} open, {inr(open.reduce((s, d) => s + (d.value ?? 0), 0))}</span>}
        </p>
        {data.deals.length === 0 ? (
          <p className="text-ink-500">No deals yet.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {data.deals.slice(0, 8).map((d) => (
              <li key={d.id} className="flex justify-between gap-2">
                <Link className="truncate text-primary hover:underline" href={`/deals/${d.id}`}>
                  {d.name}
                </Link>
                <span className="whitespace-nowrap text-ink-500">
                  {d.status === 'open' ? d.stage_name ?? 'Open' : d.status === 'won' ? 'Won' : 'Lost'} · {inr(d.value)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div>
        <p className="mb-1 font-semibold">Quotes and invoices</p>
        {data.invoices.length === 0 ? (
          <p className="text-ink-500">None yet.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {data.invoices.slice(0, 8).map((i) => (
              <li key={i.id} className="flex justify-between gap-2">
                <Link className="text-primary hover:underline" href={`/invoices?open=${i.id}`}>
                  {i.invoice_type === 'quote' ? 'Quote' : 'Invoice'} {i.invoice_number ?? '(draft)'}
                </Link>
                <span className="whitespace-nowrap text-ink-500">{inr(i.total_in_paise)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {data.leads && data.leads.length > 0 && (
        <div>
          <p className="mb-1 font-semibold">Leads <span className="font-normal text-ink-500">· {data.leads.length}</span></p>
          <ul className="flex flex-col gap-1">
            {data.leads.slice(0, 8).map((l) => (
              <li key={l.id}>
                <Link className="text-primary hover:underline" href={`/leads?open=${l.id}`}>
                  {l.name}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
      {data.tasks && data.tasks.length > 0 && (
        <div>
          <p className="mb-1 font-semibold">Tasks</p>
          <ul className="flex flex-col gap-1">
            {data.tasks.slice(0, 8).map((t) => (
              <li key={t.id}>
                <Link className="text-primary hover:underline" href={`/tasks/${t.id}`}>
                  #{t.number} {t.title}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
      {data.from_lead && (
        <Link className="text-primary hover:underline" href={`/leads?open=${data.from_lead.id}`}>
          Converted from a lead{data.from_lead.source ? ` (${data.from_lead.source})` : ''}
          {data.from_lead.converted_at ? ` on ${formatDate(data.from_lead.converted_at)}` : ''}
        </Link>
      )}
    </div>
  );
}
