'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Button, Skeleton, confirmAction } from '@/components/ui';
import { InlineCell } from '@/components/crm/InlineCell';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
import { ErrorState, StateBox } from '../../tasks/task-ui';

interface Entry {
  id: string;
  kind: 'phone' | 'email';
  value: string;
  comment: string | null;
  lead_id: string | null;
  lead_name: string | null;
  created_by_name: string | null;
  created_at: string;
}
interface Page {
  entries: Entry[];
  total: number;
  /** Entries before any search, so "none yet" is told apart from "none match". */
  all_count: number;
  /** Seeing the list and changing it are two rights. */
  can_edit: boolean;
}
interface AddResult {
  added: number;
  already_listed: number;
  rejected: { line: string; reason: string }[];
}

const PAGE = 50;
const field = 'h-9 rounded-md border border-line bg-surface px-3 text-base focus-visible:outline-none focus-visible:ring';

/**
 * The exceptions list (CRM-35): phone numbers and emails that never create a lead or a deal on their own from an incoming email or
 * call. Web forms and chats are not blocked. A lead marked "do not contact" adds its numbers and emails here.
 */
export function ExceptionsView() {
  const [data, setData] = useState<Page | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<'' | Entry['kind']>('');
  const [page, setPage] = useState(0);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [text, setText] = useState('');
  const [comment, setComment] = useState('');
  const [result, setResult] = useState<AddResult | null>(null);
  const [notice, setNotice] = useState('');
  const [adding, once] = useOnce();

  // The search box waits for a pause in typing before asking the server.
  useEffect(() => {
    const t = setTimeout(() => {
      setQ(search.trim());
      setPage(0);
    }, 300);
    return () => clearTimeout(t);
  }, [search]);

  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ take: String(PAGE), skip: String(page * PAGE) });
      if (q) qs.set('search', q);
      if (kind) qs.set('kind', kind);
      setData(await api<Page>(`/crm-exceptions?${qs}`));
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, [q, kind, page]);
  useEffect(() => {
    // Loading the list when the page, search or paging changes is what this effect is for.
    void load();
  }, [load]);

  const add = () =>
    once(async () => {
      setNotice('');
      try {
        const r = await api<AddResult>('/crm-exceptions', { method: 'POST', body: { text, comment } });
        setResult(r);
        if (r.rejected.length === 0) setText('');
        else setText(r.rejected.map((x) => x.line).join('\n'));
        await load();
      } catch (err) {
        setResult(null);
        setNotice(err instanceof Error ? err.message : 'Could not add');
      }
    });

  const remove = async (ids: string[]) => {
    if (!(await confirmAction(`Remove ${ids.length === 1 ? 'this entry' : `${ids.length} entries`}? Emails and calls from ${ids.length === 1 ? 'it' : 'them'} can open new leads again.`))) return;
    try {
      await api('/crm-exceptions/remove', { method: 'POST', body: { ids } });
      setTicked(new Set());
      setNotice(`${ids.length} removed.`);
      await load();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not remove');
    }
  };

  const total = data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE));
  const rows = data?.entries ?? [];
  const canEdit = data?.can_edit ?? false;

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div>
        <Link href="/settings" className="text-sm text-primary hover:underline">
          ← Settings
        </Link>
        <h1 className="text-3xl font-semibold">Exceptions</h1>
        <p className="text-base text-ink-500">Phone numbers and emails that never create a lead or deal on their own from an incoming email or call. Web forms and chats are not blocked.</p>
      </div>

      {data && !canEdit && <p className="text-sm text-ink-500">You can see this list. Changing it needs the right to manage exceptions, which an admin can give your role.</p>}
      {canEdit && <section className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-4" aria-label="Add to the list">
        <label className="flex flex-col gap-1 text-sm font-medium">
          Phone numbers and emails, one per line
          <textarea
            className="min-h-24 rounded-md border border-line bg-surface px-3 py-2 text-base font-normal"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={'98765 43210 | Sales calls\nspam@example.in; Newsletters'}
          />
        </label>
        <p className="text-sm text-ink-500">Add a comment to a line after “|” or “;”, like “98765 43210 | Sales calls”, or one comment for all of them below.</p>
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex min-w-56 flex-1 flex-col gap-1 text-sm font-medium">
            Comment for every line (optional)
            <input className={`${field} font-normal`} value={comment} maxLength={300} onChange={(e) => setComment(e.target.value)} />
          </label>
          <Button variant="primary" loading={adding} disabled={!text.trim()} onClick={() => void add()}>
            Add to the list
          </Button>
        </div>
        {result && (
          <div role="status" className="text-sm">
            <p>
              {result.added} added{result.already_listed ? `, ${result.already_listed} already on the list` : ''}
              {result.rejected.length ? `, ${result.rejected.length} could not be used:` : '.'}
            </p>
            {result.rejected.length > 0 && (
              <ul className="mt-1 list-disc pl-5 text-danger-text">
                {result.rejected.map((r) => (
                  <li key={r.line}>
                    {r.line}: {r.reason}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {notice && !result && (
          <p role="alert" className="text-sm text-danger-text">
            {notice}
          </p>
        )}
      </section>}

      {error ? (
        <ErrorState error={error} onRetry={() => void load()} what="exceptions" />
      ) : data === null ? (
        <div className="flex flex-col gap-2" aria-busy="true">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : data.all_count === 0 ? (
        <StateBox title="Nothing on the list yet">{canEdit ? 'Add numbers and emails above, or mark' : 'Mark'} a lead “do not contact” and its numbers and emails are added for you.</StateBox>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <input type="search" aria-label="Search the list" placeholder="Search a number, email or comment" className={`${field} min-w-56 flex-1`} value={search} onChange={(e) => setSearch(e.target.value)} />
            <select
              aria-label="Type"
              className={field}
              value={kind}
              onChange={(e) => {
                setKind(e.target.value as typeof kind);
                setPage(0);
                setTicked(new Set());
              }}
            >
              <option value="">Phones and emails</option>
              <option value="phone">Phone numbers</option>
              <option value="email">Emails</option>
            </select>
            {canEdit && ticked.size > 0 && (
              <Button variant="danger" size="sm" onClick={() => void remove([...ticked])}>
                Remove {ticked.size} selected
              </Button>
            )}
          </div>
          {notice && result === null && (
            <p role="status" className="text-sm text-ink-500">
              {notice}
            </p>
          )}
          {total === 0 ? (
            <StateBox
              title="Nothing matches"
              action={
                <Button
                  onClick={() => {
                    setSearch('');
                    setQ('');
                    setKind('');
                  }}
                >
                  Clear the search and filter
                </Button>
              }
            >
              Try a different number, email or word.
            </StateBox>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-line bg-surface">
              <table className="w-full text-sm">
                <thead className="bg-surface-subtle text-ink-500">
                  <tr>
                    {canEdit && <th className="w-8 p-3">
                      <input
                        type="checkbox"
                        aria-label="Select all on this page"
                        checked={rows.length > 0 && rows.every((r) => ticked.has(r.id))}
                        onChange={(e) => setTicked(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())}
                      />
                    </th>}
                    <th className="p-3 text-left">Number or email</th>
                    <th className="p-3 text-left">Comment</th>
                    <th className="p-3 text-left">Added</th>
                    <th className="p-3 text-left">From</th>
                    {canEdit && <th className="w-20 p-3" />}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {rows.map((e) => (
                    <tr key={e.id} className="hover:bg-surface-subtle">
                      {canEdit && <td className="p-3">
                        <input
                          type="checkbox"
                          aria-label={`Select ${e.value}`}
                          checked={ticked.has(e.id)}
                          onChange={(ev) =>
                            setTicked((s) => {
                              const n = new Set(s);
                              if (ev.target.checked) n.add(e.id);
                              else n.delete(e.id);
                              return n;
                            })
                          }
                        />
                      </td>}
                      <td className="p-3">
                        <span className="font-mono">{e.value}</span> <span className="ml-1 rounded-sm bg-surface-subtle px-1 text-xs text-ink-500">{e.kind === 'phone' ? 'Phone' : 'Email'}</span>
                      </td>
                      <td className="p-3 text-ink-700">
                        <InlineCell
                          label="Comment"
                          display={e.comment ?? '—'}
                          raw={e.comment}
                          canEdit={canEdit}
                          onSave={async (v) => {
                            const r = await api<{ comment: string | null }>(`/crm-exceptions/${e.id}`, { method: 'PUT', body: { comment: v } });
                            setData((d) => (d ? { ...d, entries: d.entries.map((x) => (x.id === e.id ? { ...x, comment: r.comment } : x)) } : d));
                          }}
                        />
                      </td>
                      <td className="whitespace-nowrap p-3 text-ink-700">
                        {formatDate(e.created_at)}
                        {e.created_by_name ? ` · ${e.created_by_name}` : ''}
                      </td>
                      <td className="p-3 text-ink-700">
                        {e.lead_id && e.lead_name ? (
                          <Link href={`/leads?open=${e.lead_id}`} className="text-primary hover:underline">
                            Lead: {e.lead_name}
                          </Link>
                        ) : (
                          '—'
                        )}
                      </td>
                      {canEdit && <td className="p-3 text-right">
                        <Button size="sm" onClick={() => void remove([e.id])}>
                          Remove
                        </Button>
                      </td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {pages > 1 && (
            <div className="flex items-center justify-between text-sm">
              <p className="text-ink-500">
                {page * PAGE + 1}–{Math.min(total, (page + 1) * PAGE)} of {total.toLocaleString('en-IN')}
              </p>
              <span className="flex gap-2">
                <Button size="sm" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
                  Previous
                </Button>
                <Button size="sm" disabled={page >= pages - 1} onClick={() => setPage((p) => p + 1)}>
                  Next
                </Button>
              </span>
            </div>
          )}
        </>
      )}
    </div>
  );
}
