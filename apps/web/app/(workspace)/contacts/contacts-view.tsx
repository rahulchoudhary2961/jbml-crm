'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Avatar, Button, Labeled, Modal, Tabs, fieldBase, fieldClass } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { downloadText, parseCsv, rowsToObjects, toCsv, waNumber } from '@/lib/csv';
import { formatDate } from '@/lib/tasks';
import { ErrorState, StateBox } from '../tasks/task-ui';

export interface Contact {
  id: string;
  company_id: string | null;
  company_name: string | null;
  first_name: string;
  last_name: string | null;
  email: string | null;
  phone_normalized: string | null;
  title: string | null;
  department: string | null;
  billing_address: string | null;
  shipping_address: string | null;
  created_at: string;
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
  phone: string | null;
  billing_address: string | null;
  shipping_address: string | null;
  contact_count: number;
  created_at: string;
}

const fullName = (c: Contact) => [c.first_name, c.last_name].filter(Boolean).join(' ');
const initials = (c: Contact) => `${c.first_name[0] ?? ''}${c.last_name?.[0] ?? c.first_name[1] ?? ''}`.toUpperCase();

/** Contacts and companies (CRM-08). */
export function ContactsView() {
  const [tab, setTab] = useState<'people' | 'companies'>('people');
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [query, setQuery] = useState('');
  const [companyFilter, setCompanyFilter] = useState('any');
  const [selected, setSelected] = useState<{ type: 'person' | 'company'; id: string } | null>(null);
  const [editing, setEditing] = useState<{ type: 'person' | 'company'; id?: string; companyId?: string } | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [now] = useState(() => Date.now());

  const load = useCallback(async () => {
    try {
      const [c, co] = await Promise.all([api<{ contacts: Contact[] }>('/contacts'), api<{ companies: Company[] }>('/companies')]);
      setContacts(c.contacts);
      setCompanies(co.companies);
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
  }, [load]);

  const q = query.trim().toLowerCase();
  const people = useMemo(
    () =>
      contacts.filter(
        (p) =>
          (companyFilter === 'any' || (companyFilter === 'none' ? !p.company_id : p.company_id === companyFilter)) &&
          (!q || `${fullName(p)} ${p.email ?? ''} ${p.phone_normalized ?? ''} ${p.company_name ?? ''} ${p.title ?? ''}`.toLowerCase().includes(q)),
      ),
    [contacts, q, companyFilter],
  );
  const orgs = useMemo(
    () => companies.filter((c) => !q || `${c.name} ${c.gstin ?? ''} ${c.industry ?? ''} ${c.phone ?? ''}`.toLowerCase().includes(q)),
    [companies, q],
  );

  const changed = (msg: string) => {
    setNotice({ ok: true, text: msg });
    void load();
  };

  const exportCsv = () => {
    const day = new Date(now).toISOString().slice(0, 10);
    if (tab === 'people') {
      downloadText(
        `contacts-${day}.csv`,
        toCsv(['First name', 'Last name', 'Company', 'Title', 'Email', 'Phone', 'Created'], people.map((p) => [p.first_name, p.last_name, p.company_name, p.title, p.email, p.phone_normalized, formatDate(p.created_at)])),
      );
    } else {
      downloadText(
        `companies-${day}.csv`,
        toCsv(['Company', 'GSTIN', 'PAN', 'State code', 'Industry', 'Phone', 'Website', 'Billing address', 'People'], orgs.map((c) => [c.name, c.gstin, c.pan, c.state_code, c.industry, c.phone, c.website, c.billing_address, c.contact_count])),
      );
    }
  };

  const selPerson = selected?.type === 'person' ? contacts.find((c) => c.id === selected.id) : undefined;
  const selCompany = selected?.type === 'company' ? companies.find((c) => c.id === selected.id) : selPerson?.company_id ? companies.find((c) => c.id === selPerson.company_id) : undefined;

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold">Contacts</h1>
          <p className="text-base text-ink-500">
            {contacts.length} people · {companies.length} companies
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => setImportOpen(true)}>Import</Button>
          <Button onClick={exportCsv} disabled={(tab === 'people' ? people : orgs).length === 0}>
            Export
          </Button>
          <Button onClick={() => setEditing({ type: 'company' })}>New company</Button>
          <Button variant="primary" onClick={() => setEditing({ type: 'person' })}>
            New contact
          </Button>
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

      <Tabs
        tabs={[
          { id: 'people', label: 'People', count: contacts.length },
          { id: 'companies', label: 'Companies', count: companies.length },
        ]}
        value={tab}
        onChange={(id) => setTab(id as 'people' | 'companies')}
        label="Contact views"
        idPrefix="contacts"
      />

      <div className="flex flex-wrap items-center gap-2">
        <input type="search" aria-label="Search" placeholder={tab === 'people' ? 'Search name, phone, email, company' : 'Search company, GSTIN, industry'} value={query} onChange={(e) => setQuery(e.target.value)} className={cn(fieldBase, 'w-80')} />
        {tab === 'people' && (
          <select aria-label="Company" className={cn(fieldBase, 'w-56')} value={companyFilter} onChange={(e) => setCompanyFilter(e.target.value)}>
            <option value="any">Company: any</option>
            <option value="none">No company</option>
            {companies.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        )}
      </div>

      {loading ? (
        <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">
          Loading contacts…
        </div>
      ) : error ? (
        <ErrorState error={error} what="contacts" onRetry={() => void load()} />
      ) : (tab === 'people' ? contacts : companies).length === 0 ? (
        <StateBox
          title={tab === 'people' ? 'No contacts yet' : 'No companies yet'}
          action={
            <span className="flex gap-2">
              <Button variant="primary" onClick={() => setEditing({ type: tab === 'people' ? 'person' : 'company' })}>
                {tab === 'people' ? 'New contact' : 'New company'}
              </Button>
              <Button onClick={() => setImportOpen(true)}>Import a sheet</Button>
            </span>
          }
        >
          Contacts also appear here when you convert a lead.
        </StateBox>
      ) : (tab === 'people' ? people : orgs).length === 0 ? (
        <StateBox title="Nothing matches" action={<Button onClick={() => { setQuery(''); setCompanyFilter('any'); }}>Clear search</Button>}>
          Try a different search.
        </StateBox>
      ) : (
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
          <div className="min-w-0 flex-1 overflow-x-auto rounded-lg border border-line bg-surface">
            {tab === 'people' ? (
              <table className="w-full text-sm">
                <thead className="bg-surface-subtle text-ink-500">
                  <tr>
                    <th className="p-3 text-left">Name</th>
                    <th className="p-3 text-left">Company</th>
                    <th className="p-3 text-left">Phone</th>
                    <th className="p-3 text-left">Email</th>
                    <th className="p-3 text-left">Title</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {people.map((p) => (
                    <tr key={p.id} className={cn('hover:bg-surface-hover', selected?.id === p.id && 'bg-surface-subtle')}>
                      <td className="whitespace-nowrap p-3">
                        <button type="button" className="flex items-center gap-2 text-left" onClick={() => setSelected({ type: 'person', id: p.id })}>
                          <Avatar size="sm" initials={initials(p)} tone="info" />
                          <span className="font-medium text-ink hover:underline">{fullName(p)}</span>
                        </button>
                      </td>
                      <td className="p-3 text-ink-700">{p.company_name ?? '—'}</td>
                      <td className="whitespace-nowrap p-3 text-ink-700">{p.phone_normalized ?? '—'}</td>
                      <td className="p-3 text-ink-700">{p.email ?? '—'}</td>
                      <td className="p-3 text-ink-700">{p.title ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <table className="w-full text-sm">
                <thead className="bg-surface-subtle text-ink-500">
                  <tr>
                    <th className="p-3 text-left">Company</th>
                    <th className="p-3 text-left">GSTIN</th>
                    <th className="p-3 text-left">Industry</th>
                    <th className="p-3 text-left">Phone</th>
                    <th className="p-3 text-left">People</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {orgs.map((c) => (
                    <tr key={c.id} className={cn('hover:bg-surface-hover', selected?.id === c.id && 'bg-surface-subtle')}>
                      <td className="p-3">
                        <button type="button" className="font-medium text-ink hover:underline" onClick={() => setSelected({ type: 'company', id: c.id })}>
                          {c.name}
                        </button>
                      </td>
                      <td className="whitespace-nowrap p-3 font-mono text-xs text-ink-700">{c.gstin ?? '—'}</td>
                      <td className="p-3 text-ink-700">{c.industry ?? '—'}</td>
                      <td className="whitespace-nowrap p-3 text-ink-700">{c.phone ?? '—'}</td>
                      <td className="p-3 text-ink-700">{c.contact_count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          {selected && (
            <DetailPanel
              person={selPerson}
              company={selCompany}
              colleagues={contacts.filter((c) => selCompany && c.company_id === selCompany.id && c.id !== selPerson?.id)}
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
          contact={contacts.find((c) => c.id === editing.id)}
          companyId={editing.companyId}
          companies={companies}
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
          company={companies.find((c) => c.id === editing.id)}
          onClose={() => setEditing(null)}
          onSaved={(c, isNew) => {
            setEditing(null);
            setTab('companies');
            setSelected({ type: 'company', id: c.id });
            changed(isNew ? `${c.name} added.` : 'Company saved.');
          }}
        />
      )}
      {importOpen && (
        <ImportContacts
          onClose={() => setImportOpen(false)}
          onDone={(msg) => {
            setImportOpen(false);
            changed(msg);
          }}
        />
      )}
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
  const [busy, setBusy] = useState(false);
  const wa = waNumber(person?.phone_normalized ?? company?.phone);

  const createDeal = async () => {
    if (!person) return;
    setBusy(true);
    try {
      const pipelines = await api<{ id: string }[]>('/deals/pipelines');
      if (!pipelines[0]) throw new Error('No sales pipeline exists yet');
      const deal = await api<{ id: string }>('/deals', {
        method: 'POST',
        body: { name: `Deal with ${company?.name ?? fullName(person)}`, pipeline_id: pipelines[0].id, contact_id: person.id },
      });
      router.push(`/deals/${deal.id}`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Could not create the deal');
      setBusy(false);
    }
  };

  const del = async () => {
    const what = person ? fullName(person) : company!.name;
    if (!confirm(`Delete ${what}?${!person && company?.contact_count ? ' Its people stay, without a company.' : ''} This cannot be undone.`)) return;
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
            <a className="inline-flex h-8 items-center rounded-md border border-line px-2 text-sm font-medium hover:bg-surface-hover" href={`https://wa.me/${wa}`} target="_blank" rel="noreferrer">
              WhatsApp
            </a>
            <a className="inline-flex h-8 items-center rounded-md border border-line px-2 text-sm font-medium hover:bg-surface-hover" href={`tel:+${wa}`}>
              Call
            </a>
          </>
        )}
        {person?.email && (
          <a className="inline-flex h-8 items-center rounded-md border border-line px-2 text-sm font-medium hover:bg-surface-hover" href={`mailto:${person.email}`}>
            Email
          </a>
        )}
        <Button size="sm" onClick={() => onEdit(person ? 'person' : 'company', (person ?? company)!.id)}>
          Edit
        </Button>
      </div>
      <dl className="flex flex-col gap-2 text-sm">
        {person?.email && <Item label="Email" value={person.email} />}
        {person?.phone_normalized && <Item label="Phone" value={person.phone_normalized} />}
        {company?.gstin && <Item label="GSTIN" value={company.gstin} mono />}
        {company?.pan && <Item label="PAN" value={company.pan} mono />}
        {company?.phone && !person && <Item label="Phone" value={company.phone} />}
        {company?.website && <Item label="Website" value={company.website} />}
        {(person?.billing_address || company?.billing_address) && <Item label="Billing address" value={(person?.billing_address || company?.billing_address)!} />}
        {(person?.shipping_address || company?.shipping_address) && <Item label="Shipping address" value={(person?.shipping_address || company?.shipping_address)!} />}
      </dl>
      {company && (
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
          <Button size="sm" className="mt-2" onClick={() => onAddPerson(company.id)}>
            + Add person
          </Button>
          {person && (
            <button type="button" className="mt-2 block text-sm text-primary hover:underline" onClick={() => onSelect('company', company.id)}>
              Open {company.name}
            </button>
          )}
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
      <button type="button" onClick={() => void del()} className="self-start text-sm text-danger-text hover:underline">
        Delete {person ? 'contact' : 'company'}
      </button>
    </aside>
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
  companies,
  onClose,
  onSaved,
}: {
  contact?: Contact;
  companyId?: string;
  companies: Company[];
  onClose: () => void;
  onSaved: (c: Contact, isNew: boolean) => void;
}) {
  const [f, setF] = useState({
    first_name: contact?.first_name ?? '',
    last_name: contact?.last_name ?? '',
    company_id: contact?.company_id ?? companyId ?? '',
    title: contact?.title ?? '',
    email: contact?.email ?? '',
    phone: contact?.phone_normalized ?? '',
    billing_address: contact?.billing_address ?? '',
    shipping_address: contact?.shipping_address ?? '',
  });
  const [error, setError] = useState('');
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const body = { ...f, company_id: f.company_id || null };
      const saved = contact
        ? await api<Contact>(`/contacts/${contact.id}`, { method: 'PUT', body })
        : await api<Contact>('/contacts', { method: 'POST', body });
      onSaved(saved, !contact);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
    }
  };
  return (
    <Modal title={contact ? 'Edit contact' : 'New contact'} onClose={onClose}>
      <form onSubmit={save} className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <Labeled label="First name">
          <input autoFocus required className={fieldClass} value={f.first_name} onChange={set('first_name')} />
        </Labeled>
        <Labeled label="Last name">
          <input className={fieldClass} value={f.last_name} onChange={set('last_name')} />
        </Labeled>
        <Labeled label="Company">
          <select className={fieldClass} value={f.company_id} onChange={set('company_id')}>
            <option value="">No company</option>
            {companies.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </Labeled>
        <Labeled label="Job title">
          <input className={fieldClass} value={f.title} onChange={set('title')} />
        </Labeled>
        <Labeled label="Phone">
          <input type="tel" className={fieldClass} value={f.phone} onChange={set('phone')} placeholder="98765 43210" />
        </Labeled>
        <Labeled label="Email">
          <input type="email" className={fieldClass} value={f.email} onChange={set('email')} />
        </Labeled>
        <Labeled label="Billing address" className="md:col-span-2">
          <textarea className="min-h-16 rounded-md border border-line bg-surface px-3 py-2 text-base" value={f.billing_address} onChange={set('billing_address')} />
        </Labeled>
        <Labeled label="Shipping address" className="md:col-span-2">
          <textarea className="min-h-16 rounded-md border border-line bg-surface px-3 py-2 text-base" value={f.shipping_address} onChange={set('shipping_address')} />
        </Labeled>
        {error && <p role="alert" className="text-sm text-danger-text md:col-span-2">{error}</p>}
        <div className="flex justify-end md:col-span-2">
          <Button type="submit" variant="primary">
            Save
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
    phone: company?.phone ?? '',
    website: company?.website ?? '',
    employee_count: company?.employee_count?.toString() ?? '',
    billing_address: company?.billing_address ?? '',
    shipping_address: company?.shipping_address ?? '',
  });
  const [error, setError] = useState('');
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const body = { ...f, employee_count: f.employee_count ? Number(f.employee_count) : null, pan: f.gstin ? undefined : f.pan };
      const saved = company
        ? await api<Company>(`/companies/${company.id}`, { method: 'PUT', body })
        : await api<Company>('/companies', { method: 'POST', body });
      onSaved(saved, !company);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
    }
  };
  return (
    <Modal title={company ? 'Edit company' : 'New company'} onClose={onClose}>
      <form onSubmit={save} className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <Labeled label="Company name" className="md:col-span-2">
          <input autoFocus required className={fieldClass} value={f.name} onChange={set('name')} />
        </Labeled>
        <Labeled label="GSTIN (fills the state and PAN)">
          <input className={cn(fieldClass, 'uppercase')} value={f.gstin} onChange={set('gstin')} maxLength={15} placeholder="27AAPFU0939F1ZV" />
        </Labeled>
        <Labeled label="PAN">
          <input className={cn(fieldClass, 'uppercase')} value={f.gstin ? f.gstin.slice(2, 12) : f.pan} onChange={set('pan')} disabled={!!f.gstin} maxLength={10} />
        </Labeled>
        <Labeled label="Industry">
          <input className={fieldClass} value={f.industry} onChange={set('industry')} />
        </Labeled>
        <Labeled label="Phone">
          <input className={fieldClass} value={f.phone} onChange={set('phone')} />
        </Labeled>
        <Labeled label="Website">
          <input className={fieldClass} value={f.website} onChange={set('website')} />
        </Labeled>
        <Labeled label="Employees">
          <input inputMode="numeric" className={fieldClass} value={f.employee_count} onChange={set('employee_count')} />
        </Labeled>
        <Labeled label="Billing address" className="md:col-span-2">
          <textarea className="min-h-16 rounded-md border border-line bg-surface px-3 py-2 text-base" value={f.billing_address} onChange={set('billing_address')} />
        </Labeled>
        <Labeled label="Shipping address" className="md:col-span-2">
          <textarea className="min-h-16 rounded-md border border-line bg-surface px-3 py-2 text-base" value={f.shipping_address} onChange={set('shipping_address')} />
        </Labeled>
        {error && <p role="alert" className="text-sm text-danger-text md:col-span-2">{error}</p>}
        <div className="flex justify-end md:col-span-2">
          <Button type="submit" variant="primary">
            Save
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function ImportContacts({ onClose, onDone }: { onClose: () => void; onDone: (msg: string) => void }) {
  const [rows, setRows] = useState<Record<string, string>[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const read = async (file: File) => {
    setError('');
    if (/\.xlsx?$/i.test(file.name)) return setError('Please save the sheet as CSV first: in Excel choose File → Save As → CSV UTF-8.');
    const { objects, missing } = rowsToObjects(parseCsv(await file.text()), {
      name: ['name', 'full name', 'contact name'],
      first_name: ['first name', 'firstname'],
      last_name: ['last name', 'lastname', 'surname'],
      company: ['company', 'company name', 'organisation', 'organization', 'firm'],
      title: ['title', 'job title', 'designation'],
      phone: ['phone', 'mobile', 'phone number', 'mobile number', 'whatsapp'],
      email: ['email', 'email address', 'e-mail'],
    });
    if (missing.includes('name') && missing.includes('first_name')) return setError('The first row needs a "Name" or "First name" column.');
    setRows(objects);
  };
  const upload = async () => {
    setBusy(true);
    try {
      const r = await api<{ created: number; companies_created: number; errors: { row: number; message: string }[] }>('/contacts/import', { method: 'POST', body: { rows } });
      onDone(
        `${r.created} contacts imported${r.companies_created ? `, ${r.companies_created} new companies` : ''}.${r.errors.length ? ` ${r.errors.length} rows skipped: ${r.errors.slice(0, 3).map((e) => `row ${e.row} ${e.message}`).join('; ')}.` : ''}`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed');
      setBusy(false);
    }
  };
  return (
    <Modal title="Import contacts" onClose={onClose}>
      <p className="text-base text-ink-700">Columns: Name (or First name and Last name), Company, Title, Phone, Email. Save the sheet as CSV. Companies are matched by name or created.</p>
      <div>
        <Button size="sm" onClick={() => downloadText('contacts-template.csv', toCsv(['First name', 'Last name', 'Company', 'Title', 'Phone', 'Email'], [['Ravi', 'Gupta', 'Gupta Traders', 'Owner', '98765 01234', 'ravi@gupta.in']]))}>
          Download template
        </Button>
      </div>
      <input type="file" accept=".csv,text/csv,.xlsx,.xls" aria-label="Choose a CSV file" onChange={(e) => e.target.files?.[0] && void read(e.target.files[0])} />
      {rows && <p className="text-base">{rows.length} rows ready.</p>}
      {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
      <div className="flex justify-end">
        <Button variant="primary" disabled={!rows || busy} onClick={() => void upload()}>
          {busy ? 'Importing…' : `Import ${rows?.length ?? ''} contacts`}
        </Button>
      </div>
    </Modal>
  );
}
