'use client';

import { useMemo, useState } from 'react';
import { Search, Download, Upload } from 'lucide-react';
import { Avatar, Button, TableRow } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { formatCompactINR } from '@/lib/format';
import { contacts, contactTypes, type Person } from './contacts-data';

export function ContactsView() {
  const [tab, setTab] = useState<'people' | 'companies'>('people');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const q = query.trim().toLowerCase();
  const people = useMemo(
    () =>
      contacts.people.filter(
        (p) =>
          !q ||
          `${p.name} ${p.company} ${p.phone}`.toLowerCase().includes(q),
      ),
    [q],
  );

  const selectedPerson = contacts.people.find((p) => p.id === selectedId);
  const selectedCompany = selectedPerson
    ? contacts.companies.find((c) => c.name === selectedPerson.company)
    : null;
  const peopleAtCompany = selectedPerson
    ? contacts.people.filter((p) => p.company === selectedPerson.company)
    : [];
  const companyOpenDeals = selectedCompany
    ? peopleAtCompany.reduce((sum, p) => sum + p.openDeals.value, 0)
    : 0;

  const typeColor = (type: string) =>
    contactTypes.find((t) => t.type === type)?.color ?? '';

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold">Contacts</h1>
          <p className="text-base text-ink-500">
            2,416 people · 684 companies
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

      {/* Duplicate warning */}
      {tab === 'people' && (
        <div className="rounded-lg border border-warning-line bg-warning-faint p-3">
          <div className="flex items-center justify-between">
            <p className="text-sm text-warning-strong">
              3 possible duplicates share a phone number or email.
            </p>
            <Button size="sm" variant="ghost">
              Review and merge
            </Button>
          </div>
        </div>
      )}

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
            {q && people.length === 0 ? (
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
                    <th className="p-3 text-left">Type</th>
                    <th className="p-3 text-left">Phone</th>
                    <th className="p-3 text-left">Owner</th>
                    <th className="p-3 text-left">Open deals</th>
                    <th className="p-3 text-left">Last activity</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {people.map((person) => (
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
                            initials={person.name
                              .split(' ')
                              .map((n) => n[0])
                              .join('')}
                            tone="info"
                          />
                          <div>
                            <p className="font-medium text-ink">{person.name}</p>
                            <p className="text-xs text-ink-500">{person.role}</p>
                          </div>
                        </div>
                      </td>
                      <td className="whitespace-nowrap p-3 text-ink-700">
                        {person.company}
                      </td>
                      <td className="p-3">
                        <span
                          className={cn(
                            'inline-block rounded-full px-2 py-0.5 text-xs font-medium',
                            typeColor(person.type),
                          )}
                        >
                          {person.type}
                        </span>
                      </td>
                      <td className="whitespace-nowrap p-3 font-mono text-ink-700">
                        {person.phone}
                      </td>
                      <td className="whitespace-nowrap p-3 text-ink-700">
                        {person.owner}
                      </td>
                      <td className="whitespace-nowrap p-3">
                        {person.openDeals.count > 0 ? (
                          <>
                            <p className="text-ink">
                              {person.openDeals.count} ·{' '}
                              {formatCompactINR(person.openDeals.value)}
                            </p>
                          </>
                        ) : (
                          <p className="text-ink-500">—</p>
                        )}
                      </td>
                      <td className="p-3 text-ink-700">{person.lastActivity}</td>
                    </tr>
                  ))}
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
                  {selectedCompany.type} since {selectedCompany.clientSince} ·{' '}
                  {selectedCompany.location}
                </p>
              </div>

              {/* Open deals */}
              <div className="mb-4 rounded-lg bg-surface p-3">
                <p className="text-xs text-ink-500">Open deals</p>
                <p className="text-lg font-semibold">
                  {peopleAtCompany.length} ·{' '}
                  {formatCompactINR(companyOpenDeals)}
                </p>
              </div>

              {/* Details */}
              <div className="mb-4 space-y-2 text-sm">
                <div>
                  <p className="text-xs text-ink-500">Type</p>
                  <p className="text-ink">{selectedCompany.type}</p>
                </div>
                <div>
                  <p className="text-xs text-ink-500">Employees</p>
                  <p className="text-ink">{selectedCompany.employees}</p>
                </div>
                <div>
                  <p className="text-xs text-ink-500">Support request [GSTIN]</p>
                  <p className="text-ink font-mono">{selectedCompany.gstin}</p>
                </div>
                <div>
                  <p className="text-xs text-ink-500">None open</p>
                  <p className="text-ink">Address</p>
                </div>
                <div>
                  <p className="text-xs text-ink-500">
                    {selectedCompany.address}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-ink-500">Owner</p>
                  <p className="text-ink">{selectedCompany.owner}</p>
                </div>
              </div>

              {/* People at company */}
              <div className="mb-4">
                <h3 className="mb-2 text-sm font-semibold">
                  People at this company
                </h3>
                <ul className="space-y-1">
                  {peopleAtCompany.map((p) => (
                    <li
                      key={p.id}
                      className="flex items-center justify-between text-xs"
                    >
                      <span className="text-ink">{p.name}</span>
                      <span className="text-ink-500">{p.role}</span>
                    </li>
                  ))}
                </ul>
              </div>

              {/* Action buttons */}
              <div className="flex flex-col gap-2">
                <Button size="sm" className="w-full">
                  Open deals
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
        <div className="rounded-lg border border-line bg-surface px-6 py-12 text-center">
          <p className="text-md font-semibold">Companies view is not built yet</p>
          <p className="mt-2 text-base text-ink-500">
            For now, use the People tab to see company details.
          </p>
        </div>
      )}
    </div>
  );
}
