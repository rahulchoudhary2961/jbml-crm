'use client';

import Link from 'next/link';
import { orderBoxes, useFormLayout } from '@/lib/form-layouts';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { Button, Modal, Skeleton, Tabs, fieldBase } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { Activities } from '@/components/crm/Activities';
import { AutomationPanel } from '@/components/crm/AutomationPanel';
import { ItemForm, type ItemValues } from '@/components/crm/ItemForm';
import { LinkedItems } from '@/components/crm/LinkedItems';
import { Observers } from '@/components/crm/Observers';
import { ProductLines } from '@/components/crm/ProductLines';
import { RecordTimeline } from '@/components/crm/RecordTimeline';
import { StageDot } from '@/components/crm/StageColor';
import { TypeBadge } from '@/components/crm/TypeBadge';
import { api, ApiError } from '@/lib/api';
import { formatDay, parseRupees, rupees } from '@/lib/deals';
import { LINK_LABEL, type ItemDetail, type LinkKind, type RecordType } from '@/lib/record-types';
import type { Person } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
import { ErrorState, StateBox } from '../../../tasks/task-ui';

const toValues = (it: ItemDetail): ItemValues => ({
  title: it.title,
  stage_id: it.stage_id,
  owner_id: it.owner_id ?? '',
  amount: it.amount_manual && it.amount_in_paise !== null ? String(it.amount_in_paise / 100) : '',
  visible_to_all: it.visible_to_all,
});
const LINK_HREF: Record<LinkKind, (id: string) => string> = {
  contact: (id) => `/contacts?open=${id}`,
  company: (id) => `/contacts?company=${id}`,
  deal: (id) => `/deals/${id}`,
  item: (id) => `/records/item/${id}`,
};

/**
 * One item of a company's own record type (CRM-47): the stage bar, the type's form (layout and custom fields), its links, and tabs for the
 * timeline, activities and products. The same page for every type. A person who can see but not change the item gets the form read only.
 */
export function ItemPage({ id }: { id: string }) {
  const router = useRouter();
  const [item, setItem] = useState<ItemDetail | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [values, setValues] = useState<ItemValues | null>(null);
  const [custom, setCustom] = useState<Record<string, unknown>>({});
  const [dirty, setDirty] = useState(false);
  const [people, setPeople] = useState<Person[]>([]);
  const [tab, setTab] = useState('timeline');
  // The company's or the person's order of the tabs, without the hidden ones (ADM-13).
  const boxes = useFormLayout(`boxes:type:${item?.type.id ?? ''}`);
  const [notice, setNotice] = useState('');
  const [problem, setProblem] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [busy, once] = useOnce();

  const load = useCallback(async () => {
    try {
      const it = await api<ItemDetail>(`/items/${id}`);
      setItem(it);
      setValues(toValues(it));
      setCustom(it.custom ?? {});
      setDirty(false);
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, [id]);
  useEffect(() => {
    // Loading the item when the page opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    api<{ people: Person[] }>('/people').then((d) => setPeople(d.people)).catch(() => {});
  }, [load]);

  const after = (msg: string) => {
    setNotice(msg);
    setProblem('');
    setRefreshKey((k) => k + 1);
    void load();
  };
  const save = () =>
    void once(async () => {
      if (!item || !values) return;
      setProblem('');
      try {
        const amount = values.amount.trim() ? parseRupees(values.amount) : null;
        const r = await api<{ gone?: boolean }>(`/items/${id}`, {
          method: 'PUT',
          body: {
            title: values.title,
            stage_id: values.stage_id,
            owner_id: values.owner_id || null,
            visible_to_all: values.visible_to_all,
            ...(amount !== null || item.amount_manual ? { amount_in_paise: amount } : {}),
            // Every value the form holds, as typed (the server checks and converts them); an emptied one is cleared.
            custom: Object.fromEntries(Object.entries(custom).map(([k, v]) => [k, v === '' ? null : v])),
          },
        });
        if (r.gone) {
          router.push(`/records/${item.record_type_id}`);
          return;
        }
        after('Saved.');
      } catch (err) {
        setProblem(err instanceof Error ? err.message : 'Could not save');
      }
    });
  const moveTo = (stageId: string) =>
    void once(async () => {
      setProblem('');
      try {
        await api(`/items/${id}/stage`, { method: 'POST', body: { stage_id: stageId } });
        after('Stage changed.');
      } catch (err) {
        setProblem(err instanceof Error ? err.message : 'Could not change the stage');
      }
    });

  if (error) {
    const status = error instanceof ApiError ? error.status : 0;
    return (
      <div className="mx-auto max-w-design">
        {status === 404 ? (
          <StateBox title="Not found" action={<Link className="text-primary hover:underline" href="/recycle-bin">Open the recycle bin</Link>}>
            This item does not exist, is in the recycle bin, or your role does not let you see it.
          </StateBox>
        ) : (
          <ErrorState error={error} what="item" onRetry={() => void load()} />
        )}
      </div>
    );
  }
  if (!item || !values) {
    return (
      <div role="status" aria-label="Loading" className="mx-auto flex max-w-design flex-col gap-3">
        <Skeleton className="h-8 w-80" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  const type = item.type;
  const stageIndex = type.stages.findIndex((s) => s.id === item.stage_id);
  const allTabs = [
    { id: 'timeline', label: 'Timeline' },
    { id: 'activities', label: 'Activities' },
    ...(type.has_products ? [{ id: 'products', label: 'Products', count: item.products_count || undefined }] : []),
    { id: 'automation', label: 'Automation' },
    { id: 'links', label: 'Links', count: item.links.length || undefined },
  ];
  const tabs = orderBoxes(boxes?.layout, allTabs.map((t) => t.id)).map((id) => allTabs.find((t) => t.id === id)!);
  const open = tabs.some((t) => t.id === tab) ? tab : tabs[0]?.id;

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div>
        <Link href={`/records/${type.id}`} className="text-sm text-primary hover:underline">
          ← {type.name}
        </Link>
        <div className="mt-1 flex flex-wrap items-center gap-3">
          <TypeBadge type={type} />
          <h1 className="min-w-0 flex-1 truncate text-3xl font-semibold">{item.title}</h1>
          {type.has_products && <span className="text-xl font-semibold">{item.amount_in_paise === null ? '' : rupees(item.amount_in_paise)}</span>}
          {item.can_delete && (
            <Button variant="danger" onClick={() => setDeleting(true)}>
              Delete
            </Button>
          )}
        </div>
        <p className="text-sm text-ink-500">
          Created {formatDay(item.created_at)} · changed {formatDay(item.updated_at)} · {item.owner_name ?? 'nobody'} owns it
          {!item.can_edit && ' · you can see this item but your role does not let you change it'}
        </p>
      </div>

      <ol aria-label="Stages" className="flex flex-wrap gap-1">
        {type.stages.map((s, i) => (
          <li key={s.id}>
            <button
              type="button"
              aria-current={s.id === item.stage_id ? 'step' : undefined}
              disabled={!item.can_edit || busy || s.id === item.stage_id}
              onClick={() => moveTo(s.id)}
              className={cn(
                'inline-flex h-8 items-center gap-1 rounded-md border px-3 text-sm',
                s.id === item.stage_id ? 'border-ink bg-ink font-medium text-white' : i < stageIndex ? 'border-line bg-surface-muted' : 'border-line bg-surface',
                item.can_edit && s.id !== item.stage_id && 'hover:bg-surface-subtle',
              )}
            >
              <StageDot color={s.color} />
              {s.name}
            </button>
          </li>
        ))}
      </ol>

      <Observers key={item.id} kind="item" id={item.id} people={people} canEdit={item.can_edit} onChanged={() => setRefreshKey((k) => k + 1)} />

      {notice && (
        <p role="status" className="rounded-md border border-success-line bg-success-faint p-2 text-sm text-success-strong">
          {notice}
        </p>
      )}
      {problem && (
        <p role="alert" className="rounded-md border border-danger-line bg-danger-faint p-2 text-sm text-danger-strong">
          {problem}
        </p>
      )}

      <section aria-label="Details" className="flex max-w-4xl flex-col gap-3 rounded-lg border border-line bg-surface p-4">
          <ItemForm
            type={type}
            values={values}
            onValues={(v) => {
              setValues(v);
              setDirty(true);
            }}
            custom={custom}
            onCustom={(c) => {
              setCustom(c);
              setDirty(true);
            }}
            people={people}
            readOnly={!item.can_edit}
          />
          {item.can_edit && dirty && (
            <div className="flex justify-end gap-2">
              <Button onClick={() => void load()}>Cancel</Button>
              <Button variant="primary" disabled={busy} onClick={save}>
                Save
              </Button>
            </div>
          )}
      </section>

      {open && <Tabs tabs={tabs} value={open} onChange={setTab} label="Item" idPrefix="item-tab" />}
      <div role="tabpanel" aria-labelledby={`item-tab-${open}`}>
        {open === 'timeline' && <RecordTimeline type="item" id={item.id} canEdit={item.can_edit} refreshKey={String(refreshKey)} />}
        {open === 'activities' && <Activities type="item" id={item.id} people={people} canEdit={item.can_edit} onChanged={() => setRefreshKey((k) => k + 1)} />}
        {open === 'products' && type.has_products && <ProductLines kind="items" id={item.id} onChanged={() => void load()} />}
        {open === 'automation' && <AutomationPanel type="item" id={item.id} groupId={type.id} refreshKey={refreshKey} />}
        {open === 'links' && (
          <div className="flex flex-col gap-4">
            <Links item={item} type={type} onChanged={after} />
            <LinkedItems kind="item" id={item.id} title="Linked items of other record types" key={`li-${refreshKey}`} />
          </div>
        )}
      </div>

      {deleting && (
        <Modal title={`Delete “${item.title}”?`} onClose={() => setDeleting(false)}>
          <p className="text-base">It goes to the recycle bin for 30 days with its links, products, activities and timeline, and can be restored from there.</p>
          <div className="flex justify-end gap-2">
            <Button onClick={() => setDeleting(false)}>Keep it</Button>
            <Button
              variant="danger"
              disabled={busy}
              onClick={() =>
                void once(async () => {
                  try {
                    await api(`/items/${item.id}`, { method: 'DELETE' });
                    router.push(`/records/${type.id}`);
                  } catch (err) {
                    setDeleting(false);
                    setProblem(err instanceof Error ? err.message : 'Could not delete the item');
                  }
                })
              }
            >
              Move to the recycle bin
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}

/** The item's links to contacts, companies, deals and other items: listed, added by search, removed. */
function Links({ item, type, onChanged }: { item: ItemDetail; type: RecordType; onChanged: (msg: string) => void }) {
  const kinds: LinkKind[] = [...(type.link_contacts ? (['contact'] as const) : []), ...(type.link_companies ? (['company'] as const) : []), ...(type.link_deals ? (['deal'] as const) : [])];
  const [kind, setKind] = useState<LinkKind | ''>(kinds[0] ?? '');
  const [q, setQ] = useState('');
  const [results, setResults] = useState<{ id: string; name: string; detail: string | null }[] | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, once] = useOnce();
  useEffect(() => {
    if (!kind || kind === 'item') return;
    const t = setTimeout(() => {
      api<{ results: { id: string; name: string; detail: string | null }[] }>(`/custom-fields/record-search?target=${kind}&q=${encodeURIComponent(q.trim())}`)
        .then((r) => setResults(r.results))
        .catch(() => setResults([]));
    }, 250);
    return () => clearTimeout(t);
  }, [kind, q]);
  const add = (targetId: string) =>
    void once(async () => {
      setProblem('');
      try {
        await api(`/items/${item.id}/links`, { method: 'POST', body: { kind, id: targetId } });
        setQ('');
        onChanged('Linked.');
      } catch (err) {
        setProblem(err instanceof Error ? err.message : 'Could not link it');
      }
    });
  const remove = (linkId: string) =>
    void once(async () => {
      setProblem('');
      try {
        await api(`/items/${item.id}/links/${linkId}`, { method: 'DELETE' });
        onChanged('Link removed.');
      } catch (err) {
        setProblem(err instanceof Error ? err.message : 'Could not remove the link');
      }
    });
  return (
    <section aria-label="Links" className="flex flex-col gap-3">
      {item.links.length === 0 ? (
        <p className="text-sm text-ink-500">Not linked to anything yet.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line-subtle rounded-lg border border-line bg-surface">
          {item.links.map((l) => (
            <li key={l.id} className="flex items-center gap-2 px-3 py-2">
              <span className="w-20 text-sm text-ink-500">{LINK_LABEL[l.kind]}</span>
              {l.visible ? (
                <Link href={LINK_HREF[l.kind](l.target_id)} className="min-w-0 flex-1 truncate hover:underline">
                  {l.name}
                </Link>
              ) : (
                <span className="min-w-0 flex-1 truncate text-ink-500">{l.name}</span>
              )}
              {l.detail && <span className="text-sm text-ink-500">{l.detail}</span>}
              {item.can_edit && (
                <Button size="sm" variant="ghost" aria-label={`Remove the link to ${l.name}`} disabled={busy} onClick={() => remove(l.id)}>
                  ×
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {item.can_edit && kinds.length > 0 && (
        <div className="flex flex-col gap-2 rounded-lg border border-line bg-surface-subtle p-3">
          <div className="flex flex-wrap items-center gap-2">
            <select aria-label="Link to" className={cn(fieldBase, 'w-36')} value={kind} onChange={(e) => { setKind(e.target.value as LinkKind); setResults(null); }}>
              {kinds.map((k) => (
                <option key={k} value={k}>
                  {LINK_LABEL[k]}
                </option>
              ))}
            </select>
            <input aria-label={`Find a ${kind}`} className={cn(fieldBase, 'min-w-48 flex-1')} placeholder={`Find a ${kind}`} value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          {results && results.length === 0 && <p className="text-sm text-ink-500">{q.trim() ? `No ${kind} matches “${q.trim()}”.` : `No ${kind}s yet.`}</p>}
          <ul className="flex flex-col gap-1">
            {results?.filter((r) => !item.links.some((l) => l.target_id === r.id)).map((r) => (
              <li key={r.id}>
                <button type="button" className="w-full rounded px-2 py-1 text-left hover:bg-surface" disabled={busy} onClick={() => add(r.id)}>
                  {r.name}
                  {r.detail && <span className="text-sm text-ink-500"> · {r.detail}</span>}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {problem && <p role="alert" className="text-sm text-danger-text">{problem}</p>}
      <p className="text-sm text-ink-500">Items of other record types are linked from the “Linked items” panel: open one and add it with New, or link it from its own page.</p>
    </section>
  );
}
