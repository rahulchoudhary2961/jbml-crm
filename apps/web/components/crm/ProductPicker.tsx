'use client';

import { useEffect, useMemo, useState } from 'react';
import { ChevronRight, Folder } from 'lucide-react';
import { Button, Modal, Skeleton, fieldBase } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { rupees } from '@/lib/deals';
import { sectionTree, useSections, type Product } from '@/lib/products';
import { ErrorState, StateBox } from '@/app/(workspace)/tasks/task-ui';
import { ProductPhoto } from './ProductPhoto';

const PAGE = 50;

/** Chooses a product by going through the sections of the catalogue, or by searching all of it (CRM-09). */
export function ProductPicker({ onPick, onClose }: { onPick: (p: Product) => void; onClose: () => void }) {
  const { data, error: sectionsError, load } = useSections();
  const [at, setAt] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  const [take, setTake] = useState(PAGE);
  const [found, setFound] = useState<{ key: string; products: Product[]; total: number } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const t = setTimeout(() => { setQ(typed.trim()); setTake(PAGE); }, 250);
    return () => clearTimeout(t);
  }, [typed]);

  const tree = useMemo(() => sectionTree(data?.sections ?? []), [data]);
  const here = tree.find((s) => s.id === at) ?? null;
  const inner = q ? [] : tree.filter((s) => s.parent_id === at);
  // At the top with sections, products without one are listed under them; a search always looks in the section that is open and all in it.
  const section = at ?? (!q && tree.length ? 'none' : '');
  const key = `${section}|${q}|${take}|${tick}`;
  useEffect(() => {
    if (!data) return;
    let stop = false;
    const qs = new URLSearchParams({ take: String(take), ...(q ? { q } : {}), ...(section ? { section } : {}) });
    api<{ products: Product[]; total: number }>(`/products?${qs}`)
      .then((r) => { if (!stop) { setFound({ key, ...r }); setError(null); } })
      .catch((e) => { if (!stop) setError(e); });
    return () => { stop = true; };
  }, [data, section, q, take, key]);

  const crumbs: { id: string; name: string }[] = [];
  for (let s = here; s; s = tree.find((x) => x.id === s!.parent_id) ?? null) crumbs.unshift(s);
  const open = (id: string | null) => { setAt(id); setTake(PAGE); setTyped(''); setQ(''); };
  // In a section every product in it and in the sections inside is listed, so nothing is hidden behind one more click.
  const products = found?.products ?? null;
  const problem = sectionsError ?? error;

  return (
    <Modal title="Choose a product" onClose={onClose} wide>
      {problem ? (
        <ErrorState error={problem} what="the product catalogue" onRetry={() => { setError(null); load(); setTick((n) => n + 1); }} />
      ) : (
        <>
          <input type="search" aria-label="Search products" placeholder={here ? `Search in ${here.name}` : 'Search name, SKU, HSN'} className={cn(fieldBase, 'w-full')} value={typed} onChange={(e) => setTyped(e.target.value)} />
          {tree.length > 0 && (
            <nav aria-label="Sections" className="flex flex-wrap items-center gap-1 text-sm">
              <button type="button" className={cn('rounded px-1 hover:underline', !here && 'font-semibold')} aria-current={!here ? 'page' : undefined} onClick={() => open(null)}>All sections</button>
              {crumbs.map((c) => (
                <span key={c.id} className="flex items-center gap-1">
                  <ChevronRight size={12} aria-hidden className="text-ink-500" />
                  <button type="button" className={cn('rounded px-1 hover:underline', c.id === at && 'font-semibold')} aria-current={c.id === at ? 'page' : undefined} onClick={() => open(c.id)}>{c.name}</button>
                </span>
              ))}
            </nav>
          )}
          {!products || !data ? (
            <div role="status" aria-label="Loading products" className="flex flex-col gap-2">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : (
            <>
              {inner.length > 0 && (
                <ul aria-label="Sections" className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {inner.map((s) => (
                    <li key={s.id}>
                      <button type="button" onClick={() => open(s.id)} className="flex w-full items-center gap-2 rounded-md border border-line px-3 py-2 text-left text-base hover:bg-surface-subtle">
                        <Folder size={16} aria-hidden className="shrink-0 text-ink-500" />
                        <span className="min-w-0 flex-1 truncate">{s.name}</span>
                        <ChevronRight size={16} aria-hidden className="text-ink-500" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {products.length === 0 ? (
                q ? (
                  <StateBox title="Nothing matches" action={<Button onClick={() => { setTyped(''); setQ(''); }}>Clear search</Button>} />
                ) : here ? (
                  <p className="text-base text-ink-500">No products in this section yet.</p>
                ) : tree.length === 0 ? (
                  <StateBox title="No products yet">Add what you sell in Catalog, and it can be chosen here.</StateBox>
                ) : null
              ) : (
                <>
                  <ul aria-label="Products" className="divide-y divide-line-subtle rounded-md border border-line" aria-busy={found?.key !== key || undefined}>
                    {products.map((p) => (
                      <li key={p.id}>
                        <button type="button" onClick={() => onPick(p)} className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-surface-subtle">
                          <ProductPhoto id={p.id} has={p.has_photo} name={p.name} />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-base font-medium">{p.name}</span>
                            <span className="block truncate text-sm text-ink-500">{[p.sku, p.hsn_sac_code && `HSN/SAC ${p.hsn_sac_code}`, `GST ${Number(p.gst_rate)}%`].filter(Boolean).join(' · ')}</span>
                          </span>
                          <span className="whitespace-nowrap text-base">{rupees(p.price_in_paise)}{p.unit ? ` / ${p.unit}` : ''}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                  {found!.total > products.length && (
                    <div className="flex items-center gap-3">
                      {take < 1000 && <Button size="sm" onClick={() => setTake((n) => n + PAGE)}>Show more</Button>}
                      <span className="text-sm text-ink-500">{products.length} of {found!.total.toLocaleString('en-IN')}. Search to find one faster.</span>
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </>
      )}
    </Modal>
  );
}
