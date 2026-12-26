'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button, Skeleton, fieldBase } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { amountText, currencyOf, parseAmount, useCurrencies } from '@/lib/currencies';
import { rupees } from '@/lib/deals';
import type { Product } from '@/lib/products';
import { formatMoney, type MoneyCurrency } from '@/lib/format';
import { useOnce } from '@/lib/use-once';
import { ErrorState } from '@/app/(workspace)/tasks/task-ui';
import { ProductPhoto } from './ProductPhoto';
import { ProductPicker } from './ProductPicker';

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
  has_photo?: boolean;
}
interface Products {
  lines: Line[];
  totals: { gross: number; discount: number; subtotal: number; cgst: number; sgst: number; igst: number; tax: number; total: number };
  amount: number | null;
  amount_manual: boolean;
  /** Prices and totals are in this currency's minor units (CRM-42). */
  currency?: string;
  can_edit: boolean;
  allow_free_lines: boolean;
  can_see_catalog: boolean;
  can_set_price: boolean;
  can_discount: boolean;
}
const GST = [0, 5, 12, 18, 28, 40];
const MAX_LINES = 100;
const pct = (n: number) => `${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(n)}%`;

/**
 * Product lines on a record (CRM-09 API): add from the catalogue or a free line, change quantity, price, discount and GST in place, and a
 * live total worked out by the server with the same rules as quotes. The record's amount follows the total until someone types one.
 * Amounts are in the record's own currency (CRM-42).
 * Used by deals and by items of the company's own record types (CRM-47). A new `version` reads the lines again; `kind` is the API's: "items", "deals" or "leads".
 */
export function ProductLines({ kind, id, version, onChanged }: { kind: 'items' | 'deals' | 'leads'; id: string; version?: string; onChanged?: () => void }) {
  const currencies = useCurrencies();
  const [data, setData] = useState<Products | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [problem, setProblem] = useState('');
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
  }, [load, version]);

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
  const change = (line: Line, patch: Record<string, unknown>) => run(() => api<Products>(`/record-products/${kind}/${id}/lines/${line.id}`, { method: 'PUT', body: patch }));

  if (error) return <ErrorState error={error} what="products" onRetry={load} />;
  if (!data) return <Skeleton className="h-24 w-full" />;
  const cur = currencyOf(currencies, data.currency);
  const show = (minor: number | null) => formatMoney(minor, cur);
  const atLimit = data.lines.length >= MAX_LINES;
  // Without the catalogue and without lines of their own there is nothing a person could add.
  const canAdd = data.can_edit && (data.can_see_catalog || data.allow_free_lines);
  const photos = data.lines.some((l) => l.has_photo);

  return (
    <section aria-label="Products" className="flex flex-col gap-2">
      {data.lines.length === 0 ? (
        <p className="rounded-md border border-dashed border-line p-3 text-sm text-ink-500">No products yet.{canAdd ? ' Add one from the catalogue or type a line.' : ''}</p>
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
                    <span className="flex items-center gap-2">
                      {photos && <ProductPhoto id={l.product_id ?? ''} has={l.has_photo === true} name={l.name} className="h-8 w-8" />}
                      <span>
                        {l.name}
                        {l.unit && <span className="text-ink-500"> · {l.unit}</span>}
                      </span>
                    </span>
                  </td>
                  <td className="py-1 pr-2 text-right">
                    {data.can_edit ? (
                      <input aria-label={`Quantity of ${l.name}`} inputMode="decimal" className={cn(fieldBase, 'h-8 w-20 text-right')} defaultValue={l.quantity} onBlur={(e) => Number(e.target.value) !== l.quantity && change(l, { quantity: Number(e.target.value) })} />
                    ) : (
                      l.quantity
                    )}
                  </td>
                  <td className="py-1 pr-2 text-right">
                    {data.can_edit && data.can_set_price ? (
                      <input aria-label={`Price of ${l.name}`} inputMode="decimal" className={cn(fieldBase, 'h-8 w-28 text-right')} key={`${l.id}-${l.unit_price_in_paise}-${cur.decimals}`} defaultValue={amountText(l.unit_price_in_paise, cur.decimals) || '0'} onBlur={(e) => { const p = e.target.value.includes('-') ? null : parseAmount(e.target.value, cur.decimals); if (p === null) return setProblem('Type a price of 0 or more'); if (p !== l.unit_price_in_paise) change(l, { unit_price_in_paise: p }); }} />
                    ) : (
                      show(l.unit_price_in_paise)
                    )}
                  </td>
                  <td className="py-1 pr-2 text-right">
                    {data.can_edit && data.can_discount ? (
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
                  <td className="py-1 pr-2 text-right font-medium">{show(l.total_in_paise)}</td>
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
        <dd className="text-right">{show(data.totals.subtotal)}</dd>
        {data.totals.igst > 0 ? (
          <>
            <dt className="text-ink-500">IGST</dt>
            <dd className="text-right">{show(data.totals.igst)}</dd>
          </>
        ) : (
          <>
            <dt className="text-ink-500">CGST + SGST</dt>
            <dd className="text-right">{show(data.totals.cgst + data.totals.sgst)}</dd>
          </>
        )}
        <dt className="font-semibold">Total</dt>
        <dd className="text-right font-semibold">{show(data.totals.total)}</dd>
      </dl>
      {data.amount_manual && (
        <p className="text-sm text-ink-500">
          The amount was typed by hand ({show(data.amount)}).{' '}
          {data.can_edit && (
            <button type="button" className="text-primary hover:underline" onClick={() => run(() => api<Products>(`/record-products/${kind}/${id}/use-total`, { method: 'POST' }))}>
              Use the products total
            </button>
          )}
        </p>
      )}

      {problem && <p role="alert" className="text-sm text-danger-text">{problem}</p>}
      {canAdd && !adding && (
        <div>
          <Button size="sm" disabled={atLimit} onClick={() => setAdding(true)}>
            Add a product
          </Button>
          {atLimit && <span className="ml-2 text-sm text-ink-500">A record can have at most {MAX_LINES} lines.</span>}
        </div>
      )}
      {adding && (
        <AddLine
          currency={cur}
          catalog={data.can_see_catalog}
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

function AddLine({ currency, catalog, allowFree, busy, onCancel, onAdd }: { currency: MoneyCurrency; catalog: boolean; allowFree: boolean; busy: boolean; onCancel: () => void; onAdd: (body: Record<string, unknown>) => void }) {
  const [product, setProduct] = useState<Product | null>(null);
  // With nothing but the catalogue to choose from, the choice opens at once.
  const [browsing, setBrowsing] = useState(catalog && !allowFree);
  const productId = product?.id ?? '';
  const [name, setName] = useState('');
  const [qty, setQty] = useState('1');
  const [price, setPrice] = useState('');
  const [tax, setTax] = useState('18');
  return (
    <>
    {browsing && <ProductPicker onClose={() => setBrowsing(false)} onPick={(p) => { setProduct(p); setBrowsing(false); }} />}
    <form
      className="flex flex-wrap items-end gap-2 rounded-md border border-line bg-surface-subtle p-2"
      onSubmit={(e) => {
        e.preventDefault();
        onAdd(productId ? { product_id: productId, quantity: Number(qty) } : { name, quantity: Number(qty), unit_price_in_paise: parseAmount(price, currency.decimals) ?? 0, tax_rate: Number(tax) });
      }}
    >
      {product && (
        <p className="flex items-center gap-2 text-base">
          <ProductPhoto id={product.id} has={product.has_photo} name={product.name} className="h-8 w-8" />
          <span><span className="font-medium">{product.name}</span> · {rupees(product.price_in_paise)}</span>
          {allowFree && <Button size="sm" variant="ghost" aria-label={`Do not use ${product.name}`} onClick={() => setProduct(null)}>×</Button>}
        </p>
      )}
      {catalog && <Button size="sm" onClick={() => setBrowsing(true)}>{product ? 'Choose another' : 'Choose from the catalogue'}</Button>}
      {!productId && allowFree && (
        <>
          <label className="flex flex-col gap-1 text-sm">
            Item
            <input required className={cn(fieldBase, 'w-48')} value={name} onChange={(e) => setName(e.target.value)} placeholder="Annual maintenance" />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Price ({currency.symbol})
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
      {productId && currency.code !== 'INR' && <p className="w-full text-xs text-ink-500">The catalogue price is changed to {currency.code} at today’s rate.</p>}
      <Button type="submit" size="sm" variant="primary" disabled={busy || (!productId && !allowFree)}>
        Add
      </Button>
      <Button type="button" size="sm" onClick={onCancel}>
        Cancel
      </Button>
    </form>
    </>
  );
}
