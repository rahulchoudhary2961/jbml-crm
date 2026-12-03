'use client';

import { useMemo, useState, useEffect } from 'react';
import { Search, Download, Upload } from 'lucide-react';
import { Avatar, Button } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { formatCompactINR } from '@/lib/format';

interface Contact {
  id: string;
  first_name: string;
  last_name: string;
  email?: string;
  phone_normalized?: string;
  title?: string;
  company_id?: string;
  created_at: string;
}

interface Company {
  id: string;
  name: string;
  gstin?: string;
  website?: string;
  industry?: string;
  employee_count?: number;
  created_at: string;
}

export function ContactsView() {
  const [tab, setTab] = useState<'people' | 'companies'>('people');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const fetchData = async () => {
      try {
        const tenantId = localStorage.getItem('tenantId') || '';
        const [contactsRes, companiesRes] = await Promise.all([
          fetch('/api/contacts', { headers: { 'X-Tenant-ID': tenantId } }),
          fetch('/api/companies', { headers: { 'X-Tenant-ID': tenantId } }),
        ]);

        const contactsData = await contactsRes.json();
        const companiesData = await companiesRes.json();

        setContacts(contactsData.contacts || []);
        setCompanies(companiesData.companies || []);
      } catch (error) {
        console.error('Failed to fetch contacts:', error);
      } finally {
        setLoading(false);
      }
    };

    fetchData();
  }, []);

  const q = query.trim().toLowerCase();
  const people = useMemo(
    () =>
      contacts.filter(
        (p) =>
          !q ||
          `${p.first_name} ${p.last_name} ${p.email} ${p.phone_normalized}`.toLowerCase().includes(q),
      ),
    [q, contacts],
  );

  const selectedPerson = contacts.find((p) => p.id === selectedId);
  const selectedCompany = selectedPerson
    ? companies.find((c) => c.id === selectedPerson.company_id)
    : null;
  const peopleAtCompany = selectedPerson
    ? contacts.filter((p) => p.company_id === selectedPerson.company_id)
    : [];

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold">Contacts</h1>
          <p className="text-base text-ink-500">
            {contacts.length} people · {companies.length} companies
          </p>
        </div>
        <div className="flex gap-2">
          <Button size="sm">
            <Upload size={14} />
            Import
          </Button>
          <Button size="sm">
            <Download size={14} />
            Export
          </Button>
          <Button variant="primary">New contact</Button>
        </div>
      </div>


      {/* Tabs */}
      <div className="flex gap-6 border-b border-line">
        {(['people', 'companies'] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={cn(
              'border-b-2 py-2 text-base font-medium',
              tab === t ? 'border-primary text-ink' : 'border-transparent text-ink-500',
            )}
          >
            {t === 'people' ? 'People' : 'Companies'}
          </button>
        ))}
      </div>

      {/* Search and filters */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex h-8 w-72 items-center gap-2 rounded-md border border-line bg-surface-subtle px-3 focus-within:ring">
          <Search aria-hidden="true" size={14} className="shrink-0 text-ink-500" />
          <label htmlFor="contact-search" className="sr-only">
            Search contacts by name, phone, email, or GSTIN
          </label>
          <input
            id="contact-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search name, phone, email, GSTIN"
            className="min-w-0 flex-1 border-0 bg-transparent p-0 text-sm outline-none placeholder:text-ink-placeholder"
          />
        </div>
        <select className="h-8 rounded-md border border-line bg-surface px-2 text-sm focus-visible:outline-none focus-visible:ring">
          <option>Type: Any</option>
        </select>
        <select className="h-8 rounded-md border border-line bg-surface px-2 text-sm focus-visible:outline-none focus-visible:ring">
          <option>Owner: Anyone</option>
        </select>
        <select className="h-8 rounded-md border border-line bg-surface px-2 text-sm focus-visible:outline-none focus-visible:ring">
          <option>City</option>
        </select>
        <select className="h-8 rounded-md border border-line bg-surface px-2 text-sm focus-visible:outline-none focus-visible:ring">
          <option>Tags</option>
        </select>
      </div>

      {/* Content */}
      {tab === 'people' && (
        <div className="flex gap-4">
          {/* Table */}
          <div className="flex-1 overflow-x-auto">
            {loading ? (
              <p className="p-4 text-ink-500">Loading contacts...</p>
            ) : q && people.length === 0 ? (
              <div className="rounded-lg border border-line bg-surface px-3 py-8 text-center">
                <p className="text-md font-semibold">
                  No contacts match "{query}"
                </p>
                <p className="mt-1 text-base text-ink-500">
                  Try a different search.
                </p>
                <Button className="mt-4" onClick={() => setQuery('')}>
                  Clear search
                </Button>
              </div>
            ) : people.length === 0 ? (
              <div className="rounded-lg border border-line bg-surface px-3 py-8 text-center">
                <p className="text-md font-semibold">
                  No contacts yet
                </p>
                <p className="mt-1 text-base text-ink-500">
                  Create your first contact to get started.
                </p>
                <Button className="mt-4" variant="primary">
                  New contact
                </Button>
              </div>
            ) : (
              <table className="w-full text-sm">
                <thead className="bg-surface-subtle text-ink-500">
                  <tr>
                    <th className="w-6 p-3">
                      <input
                        type="checkbox"
                        className="h-4 w-4 cursor-pointer rounded border border-line"
                      />
                    </th>
                    <th className="p-3 text-left">Name</th>
                    <th className="p-3 text-left">Company</th>
                    <th className="p-3 text-left">Email</th>
                    <th className="p-3 text-left">Phone</th>
                    <th className="p-3 text-left">Title</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {people.map((person) => {
                    const company = companies.find((c) => c.id === person.company_id);
                    return (
                      <tr
                        key={person.id}
                        onClick={() => setSelectedId(person.id)}
                        className={cn(
                          'cursor-pointer hover:bg-surface-hover',
                          selectedId === person.id && 'bg-primary-faint',
                        )}
                      >
                        <td className="p-3">
                          <input
                            type="checkbox"
                            className="h-4 w-4 cursor-pointer rounded border border-line"
                            onClick={(e) => e.stopPropagation()}
                          />
                        </td>
                        <td className="whitespace-nowrap p-3">
                          <div className="flex items-center gap-2">
                            <Avatar
                              size="sm"
                              initials={`${person.first_name[0]}${person.last_name[0]}`}
                              tone="info"
                            />
                            <div>
                              <p className="font-medium text-ink">{person.first_name} {person.last_name}</p>
                            </div>
                          </div>
                        </td>
                        <td className="whitespace-nowrap p-3 text-ink-700">
                          {company?.name || '—'}
                        </td>
                        <td className="p-3 text-ink-700 text-xs">
                          {person.email ? person.email.substring(0, 20) + (person.email.length > 20 ? '…' : '') : '—'}
                        </td>
                        <td className="whitespace-nowrap p-3 font-mono text-ink-700 text-xs">
                          {person.phone_normalized ? person.phone_normalized.substring(0, 15) + '…' : '—'}
                        </td>
                        <td className="whitespace-nowrap p-3 text-ink-700">
                          {person.title || '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          {/* Right panel: contact details */}
          {selectedPerson && selectedCompany && (
            <div className="w-72 rounded-lg border border-line bg-surface-subtle p-4">
              <div className="mb-4">
                <h2 className="text-base font-semibold">{selectedCompany.name}</h2>
                <p className="text-xs text-ink-500">
                  {selectedCompany.industry || 'Company'}{selectedCompany.employee_count ? ` · ${selectedCompany.employee_count} employees` : ''}
                </p>
              </div>

              {/* Details */}
              <div className="mb-4 space-y-2 text-sm">
                <div>
                  <p className="text-xs text-ink-500">Contact</p>
                  <p className="text-ink font-semibold">{selectedPerson.first_name} {selectedPerson.last_name}</p>
                  <p className="text-xs text-ink-500">{selectedPerson.title || 'Contact'}</p>
                </div>
                {selectedPerson.email && (
                  <div>
                    <p className="text-xs text-ink-500">Email</p>
                    <p className="text-ink font-mono text-xs break-all">{selectedPerson.email}</p>
                  </div>
                )}
                {selectedPerson.phone_normalized && (
                  <div>
                    <p className="text-xs text-ink-500">Phone</p>
                    <p className="text-ink font-mono">{selectedPerson.phone_normalized}</p>
                  </div>
                )}
                {selectedCompany.gstin && (
                  <div>
                    <p className="text-xs text-ink-500">GSTIN</p>
                    <p className="text-ink font-mono">{selectedCompany.gstin}</p>
                  </div>
                )}
                {selectedCompany.website && (
                  <div>
                    <p className="text-xs text-ink-500">Website</p>
                    <p className="text-ink text-xs break-all">{selectedCompany.website}</p>
                  </div>
                )}
              </div>

              {/* People at company */}
              {peopleAtCompany.length > 0 && (
                <div className="mb-4">
                  <h3 className="mb-2 text-sm font-semibold">
                    Other people ({peopleAtCompany.length - 1})
                  </h3>
                  <ul className="space-y-1">
                    {peopleAtCompany.filter((p) => p.id !== selectedPerson.id).map((p) => (
                      <li
                        key={p.id}
                        className="flex items-center justify-between text-xs"
                      >
                        <span className="text-ink">{p.first_name} {p.last_name}</span>
                        <span className="text-ink-500">{p.title || 'Contact'}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Action buttons */}
              <div className="flex flex-col gap-2">
                <Button size="sm" className="w-full">
                  Create deal
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  className="w-full"
                  title="Creating invoices needs the backend"
                  disabled
                >
                  New invoice
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {tab === 'companies' && (
        <div>
          {loading ? (
            <p className="p-4 text-ink-500">Loading companies...</p>
          ) : companies.length === 0 ? (
            <div className="rounded-lg border border-line bg-surface px-6 py-12 text-center">
              <p className="text-md font-semibold">No companies yet</p>
              <p className="mt-2 text-base text-ink-500">
                Create your first company to get started.
              </p>
              <Button className="mt-4" variant="primary">
                New company
              </Button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-surface-subtle text-ink-500">
                  <tr>
                    <th className="p-3 text-left">Company</th>
                    <th className="p-3 text-left">Industry</th>
                    <th className="p-3 text-left">Employees</th>
                    <th className="p-3 text-left">GSTIN</th>
                    <th className="p-3 text-left">Website</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {companies.map((company) => (
                    <tr
                      key={company.id}
                      className="cursor-pointer hover:bg-surface-hover"
                    >
                      <td className="p-3 font-medium text-ink">{company.name}</td>
                      <td className="p-3 text-ink-700">{company.industry || '—'}</td>
                      <td className="p-3 text-ink-700">{company.employee_count || '—'}</td>
                      <td className="p-3 text-ink-700 font-mono text-xs">{company.gstin || '—'}</td>
                      <td className="p-3 text-ink-700 text-xs break-all">
                        {company.website ? company.website.substring(0, 20) + (company.website.length > 20 ? '…' : '') : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
