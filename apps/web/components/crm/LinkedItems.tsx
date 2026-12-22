'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { Button, Skeleton, StatusChip } from '@/components/ui';
import { stageTone } from '@/components/crm/StageColor';
import { api } from '@/lib/api';
import { rupees } from '@/lib/deals';
import type { Item, LinkKind, RecordType } from '@/lib/record-types';
import type { Person } from '@/lib/tasks';
import { NewItemDialog } from '@/components/crm/ItemForm';
import { TypeBadge } from '@/components/crm/TypeBadge';

interface Group {
  type: RecordType;
  items: (Pick<Item, 'id' | 'title' | 'stage_id' | 'stage_name' | 'stage_color' | 'stage_semantic' | 'owner_id' | 'owner_name' | 'amount_in_paise'> & { link_id: string })[];
  total: number;
  can_link: boolean;
}

/**
 * The items of the company's own record types linked to a deal, contact, company or item (CRM-47), one group per type the person may read.
 * A type that can link here is listed even with no items yet, with "New" to add one already linked. Renders nothing when the company has
 * no such types, so the record's page is unchanged.
 */
export function LinkedItems({ kind, id, title = 'Linked records' }: { kind: LinkKind; id: string; title?: string }) {
  const router = useRouter();
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState<RecordType | null>(null);
  const [people, setPeople] = useState<Person[]>([]);

  const load = useCallback(() => {
    api<{ types: Group[] }>(`/items/linked/${kind}/${id}`)
      .then((r) => {
        setGroups(r.types);
        setError('');
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Could not load the linked records'));
  }, [kind, id]);
  useEffect(() => {
    // Loading the linked items when the record opens is what this effect is for.
    load();
  }, [load]);
  useEffect(() => {
    if (adding && !people.length) api<{ people: Person[] }>('/people').then((d) => setPeople(d.people)).catch(() => {});
  }, [adding, people.length]);

  if (error) {
    return (
      <section aria-label={title} className="flex flex-wrap items-center gap-2 rounded-lg border border-danger-line bg-danger-faint p-3 text-sm text-danger-strong">
        {error}
        <Button size="sm" onClick={load}>
          Try again
        </Button>
      </section>
    );
  }
  if (!groups) return <Skeleton className="h-16 w-full" />;
  if (groups.length === 0) return null;

  return (
    <section aria-label={title} className="flex flex-col gap-3">
      <h2 className="text-md font-semibold">{title}</h2>
      {groups.map((g) => (
        <div key={g.type.id} className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-3">
          <div className="flex items-center gap-2">
            <TypeBadge type={g.type} size="sm" />
            <Link href={`/records/${g.type.id}`} className="flex-1 font-medium hover:underline">
              {g.type.name}
            </Link>
            <span className="text-sm text-ink-500">{g.total}</span>
            {g.can_link && g.type.levels.add !== 'none' && (
              <Button size="sm" onClick={() => setAdding(g.type)}>
                New
              </Button>
            )}
          </div>
          {g.items.length === 0 ? (
            <p className="text-sm text-ink-500">None linked yet.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-line-subtle">
              {g.items.map((it) => (
                <li key={it.link_id} className="flex flex-wrap items-center gap-2 py-1">
                  <Link href={`/records/item/${it.id}`} className="min-w-0 flex-1 truncate hover:underline">
                    {it.title}
                  </Link>
                  <StatusChip tone={stageTone(it.stage_color, it.stage_semantic === 'won' ? 'success' : it.stage_semantic === 'lost' ? 'danger' : 'neutral')}>{it.stage_name}</StatusChip>
                  <span className="text-sm text-ink-500">{it.owner_name ?? 'Nobody'}</span>
                  {g.type.has_products && it.amount_in_paise ? <span className="text-sm">{rupees(it.amount_in_paise)}</span> : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}
      {adding && (
        <NewItemDialog
          type={adding}
          people={people}
          links={[{ kind, id }]}
          onClose={() => setAdding(null)}
          onCreated={(newId) => {
            setAdding(null);
            load();
            router.push(`/records/item/${newId}`);
          }}
        />
      )}
    </section>
  );
}
