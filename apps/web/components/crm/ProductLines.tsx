'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button, Skeleton, fieldBase } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { parseRupees, rupees } from '@/lib/deals';
import { useOnce } from '@/lib/use-once';
import { ErrorState } from '@/app/(workspace)/tasks/task-ui';

interface Line {
  id: string;
  product_id: string | null;
  name: string;
  unit: string | null;
  hsn_sac_code: string | null;
  quantity: number;
  unit_price_in_paise: number;
  discount_percent: number;
  tax_rate: number;
  line_total_in_paise: number;
  tax_in_paise: number;
  total_in_paise: number;
}
interface Products {
  lines: Line[];
  totals: { gross: number; discount: number; subtotal: number; cgst: number; sgst: number; igst: number; tax: number; total: number };
  amount: number | null;
  amount_manual: boolean;
  can_edit: boolean;
  allow_free_lines: boolean;
}
interface CatalogueItem {
  id: string;
  name: string;
  price_in_paise: number;
  gst_rate: number;
  unit: string | null;
}
const GST = [0, 5, 12, 18, 28, 40];
const MAX_LINES = 100;
const pct = (n: number) => `${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(n)}%`;

/**
 * Product lines on a record (CRM-09 API): add from the catalogue or a free line, change quantity, price, discount and GST in place, and a
 * live total worked out by the server with the same rules as quotes. The record's amount follows the total until someone types one.
 * Used by items of the company's own record types (CRM-47); `kind` is the API's: "items", "deals" or "leads".
 */
export function ProductLines({ kind, id, onChanged }: { kind: 'items' | 'deals' | 'leads'; id: string; onChanged?: () => void }) {
  const [data, setData] = useState<Products | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [problem, setProblem] = useState('');
  const [catalogue, setCatalogue] = useState<CatalogueItem[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [busy, once] = useOnce();

  const load = useCallback(() => {
    api<Products>(`/record-products/${kind}/${id}`)
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch(setError);
  }, [kind, id]);
  useEffect(() => {
    // Loading the lines when the record opens is what this effect is for.
    load();
  }, [load]);

  const run = (fn: () => Promise<Products>) =>
    void once(async () => {
      setProblem('');
      try {
        setData(await fn());
        onChanged?.();
      } catch (err) {
        setProblem(err instanceof Error ? err.message : 'Could not change the products');
      }
    });
  const openAdd = () => {
    setAdding(true);
    if (!catalogue) api<{ products: CatalogueItem[] }>('/products?take=200').then((r) => setCatalogue(r.products)).catch(() => setCatalogue([]));
  };
  const change = (line: Line, patch: Record<string, unknown>) => run(() => api<Products>(`/record-products/${kind}/${id}/lines/${line.id}`, { method: 'PUT', body: patch }));

  if (error) return <ErrorState error={error} what="products" onRetry={load} />;
  if (!data) return <Skeleton className="h-24 w-full" />;
  const atLimit = data.lines.length >= MAX_LINES;

  return (
    <section aria-label="Products" className="flex flex-col gap-2">
      {data.lines.length === 0 ? (
        <p className="rounded-md border border-dashed border-line p-3 text-sm text-ink-500">No products yet.{data.can_edit ? ' Add one from the catalogue or type a line.' : ''}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-ink-500">
                <th className="py-1 pr-2 font-medium">Item</th>
                <th className="py-1 pr-2 text-right font-medium">Qty</th>
                <th className="py-1 pr-2 text-right font-medium">Price</th>
                <th className="py-1 pr-2 text-right font-medium">Discount</th>
                <th className="py-1 pr-2 text-right font-medium">GST</th>
                <th className="py-1 pr-2 text-right font-medium">Total</th>
                {data.can_edit && <th className="sr-only">Remove</th>}
              </tr>
            </thead>
            <tbody>
              {data.lines.map((l) => (
                <tr key={l.id} className="border-t border-line-subtle">
                  <td className="py-1 pr-2">
                    {l.name}
                    {l.unit && <span className="text-ink-500"> · {l.unit}</span>}
                  </td>
                  <td className="py-1 pr-2 text-right">
                    {data.can_edit ? (
                      <input aria-label={`Quantity of ${l.name}`} inputMode="decimal" className={cn(fieldBase, 'h-8 w-20 text-right')} defaultValue={l.quantity} onBlur={(e) => Number(e.target.value) !== l.quantity && change(l, { quantity: Number(e.target.value) })} />
                    ) : (
                      l.quantity
                    )}
                  </td>
                  <td className="py-1 pr-2 text-right">
                    {data.can_edit ? (
                      <input aria-label={`Price of ${l.name}`} inputMode="decimal" className={cn(fieldBase, 'h-8 w-28 text-right')} defaultValue={l.unit_price_in_paise / 100} onBlur={(e) => { const p = parseRupees(e.target.value); if (p !== null && p !== l.unit_price_in_paise) change(l, { unit_price_in_paise: p }); }} />
                    ) : (
                      rupees(l.unit_price_in_paise)
                    )}
                  </td>
                  <td className="py-1 pr-2 text-right">
                    {data.can_edit ? (
                      <input aria-label={`Discount on ${l.name}`} inputMode="decimal" className={cn(fieldBase, 'h-8 w-16 text-right')} defaultValue={l.discount_percent} onBlur={(e) => Number(e.target.value) !== l.discount_percent && change(l, { discount_percent: Number(e.target.value || 0) })} />
                    ) : (
                      pct(l.discount_percent)
                    )}
                  </td>
                  <td className="py-1 pr-2 text-right">
                    {data.can_edit ? (
                      <select aria-label={`GST on ${l.name}`} className={cn(fieldBase, 'h-8 px-1')} value={l.tax_rate} onChange={(e) => change(l, { tax_rate: Number(e.target.value) })}>
                        {[...new Set([...GST, l.tax_rate])].sort((a, b) => a - b).map((g) => (
                          <option key={g} value={g}>{pct(g)}</option>
                        ))}
                      </select>
                    ) : (
                      pct(l.tax_rate)
                    )}
                  </td>
                  <td className="py-1 pr-2 text-right font-medium">{rupees(l.total_in_paise)}</td>
                  {data.can_edit && (
                    <td className="py-1 text-right">
                      <Button size="sm" variant="ghost" aria-label={`Remove ${l.name}`} disabled={busy} onClick={() => run(() => api<Products>(`/record-products/${kind}/${id}/lines/${l.id}`, { method: 'DELETE' }))}>
                        ×
                      </Button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <dl className="ml-auto grid w-full max-w-xs grid-cols-2 gap-x-3 text-sm">
        <dt className="text-ink-500">Before GST</dt>
        <dd className="text-right">{rupees(data.totals.subtotal)}</dd>
        {data.totals.igst > 0 ? (
          <>
            <dt className="text-ink-500">IGST</dt>
            <dd className="text-right">{rupees(data.totals.igst)}</dd>
          </>
        ) : (
          <>
            <dt className="text-ink-500">CGST + SGST</dt>
            <dd className="text-right">{rupees(data.totals.cgst + data.totals.sgst)}</dd>
          </>
        )}
        <dt className="font-semibold">Total</dt>
        <dd className="text-right font-semibold">{rupees(data.totals.total)}</dd>
      </dl>
      {data.amount_manual && (
        <p className="text-sm text-ink-500">
          The amount was typed by hand ({rupees(data.amount)}).{' '}
          {data.can_edit && (
            <button type="button" className="text-primary hover:underline" onClick={() => run(() => api<Products>(`/record-products/${kind}/${id}/use-total`, { method: 'POST' }))}>
              Use the products total
            </button>
          )}
        </p>
      )}

      {problem && <p role="alert" className="text-sm text-danger-text">{problem}</p>}
      {data.can_edit && !adding && (
        <div>
          <Button size="sm" disabled={atLimit} onClick={openAdd}>
            Add a product
          </Button>
          {atLimit && <span className="ml-2 text-sm text-ink-500">A record can have at most {MAX_LINES} lines.</span>}
        </div>
      )}
      {adding && (
        <AddLine
          catalogue={catalogue}
          allowFree={data.allow_free_lines}
          busy={busy}
          onCancel={() => setAdding(false)}
          onAdd={(body) =>
            run(async () => {
              const r = await api<Products>(`/record-products/${kind}/${id}/lines`, { method: 'POST', body });
              setAdding(false);
              return r;
            })
          }
        />
      )}
    </section>
  );
}

function AddLine({ catalogue, allowFree, busy, onCancel, onAdd }: { catalogue: CatalogueItem[] | null; allowFree: boolean; busy: boolean; onCancel: () => void; onAdd: (body: Record<string, unknown>) => void }) {
  const [productId, setProductId] = useState('');
  const [name, setName] = useState('');
  const [qty, setQty] = useState('1');
  const [price, setPrice] = useState('');
  const [tax, setTax] = useState('18');
  return (
    <form
      className="flex flex-wrap items-end gap-2 rounded-md border border-line bg-surface-subtle p-2"
      onSubmit={(e) => {
        e.preventDefault();
        onAdd(productId ? { product_id: productId, quantity: Number(qty) } : { name, quantity: Number(qty), unit_price_in_paise: parseRupees(price) ?? 0, tax_rate: Number(tax) });
      }}
    >
      <label className="flex flex-col gap-1 text-sm">
        From the catalogue
        <select className={cn(fieldBase, 'w-56')} value={productId} onChange={(e) => setProductId(e.target.value)}>
          <option value="">{catalogue === null ? 'Loading…' : allowFree ? 'A line not in the catalogue' : 'Choose a product'}</option>
          {(catalogue ?? []).map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} · {rupees(p.price_in_paise)}
            </option>
          ))}
        </select>
      </label>
      {!productId && allowFree && (
        <>
          <label className="flex flex-col gap-1 text-sm">
            Item
            <input required className={cn(fieldBase, 'w-48')} value={name} onChange={(e) => setName(e.target.value)} placeholder="Annual maintenance" />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Price (₹)
            <input required inputMode="decimal" className={cn(fieldBase, 'w-28')} value={price} onChange={(e) => setPrice(e.target.value)} placeholder="25,000" />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            GST
            <select className={cn(fieldBase, 'w-20 px-1')} value={tax} onChange={(e) => setTax(e.target.value)}>
              {GST.map((g) => (
                <option key={g} value={g}>{pct(g)}</option>
              ))}
            </select>
          </label>
        </>
      )}
      <label className="flex flex-col gap-1 text-sm">
        Qty
        <input required inputMode="decimal" className={cn(fieldBase, 'w-16')} value={qty} onChange={(e) => setQty(e.target.value)} />
      </label>
      <Button type="submit" size="sm" variant="primary" disabled={busy || (!productId && !allowFree)}>
        Add
      </Button>
      <Button type="button" size="sm" onClick={onCancel}>
        Cancel
      </Button>
    </form>
  );
}
