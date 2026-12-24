'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Labeled, Modal, fieldBase, fieldClass, confirmAction } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { downloadText, rowsToObjects, toCsv } from '@/lib/csv';
import { readSheet } from '@/lib/sheet';
import { parseRupees, rupees } from '@/lib/deals';
import { plural } from '@/lib/format';
import { GST_SLABS } from '@/lib/invoices';
import { ErrorState, StateBox } from '../tasks/task-ui';
import { useOnce } from '@/lib/use-once';

interface Product {
  id: string;
  name: string;
  description: string | null;
  sku: string;
  hsn_sac_code: string | null;
  gst_rate: string;
  price_in_paise: number;
  unit: string | null;
}

/** Products and services with HSN/SAC, unit, price and GST rate (CRM-09). */
export function CatalogView() {
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<Product | 'new' | null>(null);

  const load = useCallback(async () => {
    try {
      setProducts((await api<{ products: Product[] }>('/products')).products);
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

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return products.filter((p) => !q || `${p.name} ${p.sku} ${p.hsn_sac_code ?? ''}`.toLowerCase().includes(q));
  }, [products, query]);

  const importCsv = async (file: File) => {
    let cells: string[][];
    try {
      cells = await readSheet(file);
    } catch (err) {
      return setNotice({ ok: false, text: err instanceof Error ? err.message : 'This file could not be read.' });
    }
    const { objects, missing } = rowsToObjects(cells, {
      name: ['name', 'product', 'item'],
      price: ['price', 'rate', 'mrp', 'selling price'],
      gst: ['gst', 'gst rate', 'gst %', 'tax'],
      hsn: ['hsn', 'sac', 'hsn/sac', 'hsn code', 'hsn sac'],
      unit: ['unit', 'uom'],
      sku: ['sku', 'code', 'item code'],
    });
    if (missing.includes('name') || missing.includes('price')) return setNotice({ ok: false, text: 'The sheet needs Name and Price columns.' });
    if (!objects.length) return setNotice({ ok: false, text: 'The file has headings but no rows under them.' });
    let ok = 0;
    const bad: number[] = [];
    for (const [i, r] of objects.entries()) {
      try {
        await api('/products', {
          method: 'POST',
          body: { name: r.name, price_in_paise: parseRupees(r.price) ?? -1, gst_rate: Number(r.gst.replace('%', '') || 0), hsn_sac_code: r.hsn || undefined, unit: r.unit || undefined, sku: r.sku || undefined },
        });
        ok++;
      } catch {
        bad.push(i + 2);
      }
    }
    setNotice({ ok: bad.length === 0, text: `${plural(ok, 'product')} imported.${bad.length ? ` Rows with problems: ${bad.slice(0, 10).join(', ')}.` : ''}` });
    await load();
  };

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold">Catalog</h1>
          <p className="text-base text-ink-500">Products and services. Adding one to a quote fills its price, GST rate and HSN/SAC code.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <label className="inline-flex h-9 cursor-pointer items-center rounded-md border border-line bg-surface px-3 text-base font-medium hover:bg-surface-subtle">
            Import
            <input type="file" accept=".csv,text/csv,.xlsx,.xls" aria-label="Choose an Excel or CSV file to import" className="sr-only" onClick={(e) => { e.currentTarget.value = ''; }} onChange={(e) => e.target.files?.[0] && void importCsv(e.target.files[0])} />
          </label>
          <Button
            onClick={() => downloadText('products.csv', toCsv(['Name', 'SKU', 'HSN/SAC', 'Unit', 'Price', 'GST %'], (products.length ? products : [{ name: 'Raw silk', sku: '', hsn_sac_code: '5007', unit: 'metre', price_in_paise: 120000, gst_rate: '5' } as Product]).map((p) => [p.name, p.sku, p.hsn_sac_code, p.unit, (p.price_in_paise / 100).toFixed(2), Number(p.gst_rate)])))}
          >
            {products.length ? 'Export' : 'Download template'}
          </Button>
          <Button variant="primary" onClick={() => setEditing('new')}>New product</Button>
        </div>
      </div>
      {notice && (
        <p role={notice.ok ? 'status' : 'alert'} className={cn('flex justify-between rounded-lg border p-3 text-base', notice.ok ? 'border-success-line bg-success-subtle' : 'border-danger-line bg-danger-faint text-danger-strong')}>
          {notice.text}
          <button type="button" aria-label="Dismiss" onClick={() => setNotice(null)} className="px-2">×</button>
        </p>
      )}
      <input type="search" aria-label="Search products" placeholder="Search name, SKU, HSN" className={cn(fieldBase, 'w-72')} value={query} onChange={(e) => setQuery(e.target.value)} />
      {loading ? (
        <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">Loading…</div>
      ) : error ? (
        <ErrorState error={error} what="products" onRetry={() => void load()} />
      ) : products.length === 0 ? (
        <StateBox title="No products yet" action={<Button variant="primary" onClick={() => setEditing('new')}>Add a product</Button>}>
          Add what you sell once, with its HSN/SAC code and GST rate, and quotes fill in by themselves.
        </StateBox>
      ) : shown.length === 0 ? (
        <StateBox title="Nothing matches" action={<Button onClick={() => setQuery('')}>Clear search</Button>} />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-surface">
          <table className="w-full text-sm">
            <thead className="bg-surface-subtle text-ink-500">
              <tr>
                <th className="p-3 text-left">Product</th>
                <th className="p-3 text-left">SKU</th>
                <th className="p-3 text-left">HSN/SAC</th>
                <th className="p-3 text-right">Price</th>
                <th className="p-3 text-right">GST</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {shown.map((p) => (
                <tr key={p.id} className="hover:bg-surface-subtle">
                  <td className="p-3">
                    <button type="button" className="font-medium text-ink hover:underline" onClick={() => setEditing(p)}>{p.name}</button>
                    {p.description && <p className="text-xs text-ink-500">{p.description}</p>}
                  </td>
                  <td className="p-3 text-ink-700">{p.sku}</td>
                  <td className="p-3 text-ink-700">{p.hsn_sac_code ?? '—'}</td>
                  <td className="whitespace-nowrap p-3 text-right">{rupees(p.price_in_paise)}{p.unit ? ` / ${p.unit}` : ''}</td>
                  <td className="p-3 text-right">{Number(p.gst_rate)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && (
        <ProductForm
          product={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={(msg) => {
            setEditing(null);
            setNotice({ ok: true, text: msg });
            void load();
          }}
        />
      )}
    </div>
  );
}

function ProductForm({ product, onClose, onSaved }: { product?: Product; onClose: () => void; onSaved: (msg: string) => void }) {
  const [f, setF] = useState({
    name: product?.name ?? '',
    description: product?.description ?? '',
    sku: product?.sku ?? '',
    hsn_sac_code: product?.hsn_sac_code ?? '',
    unit: product?.unit ?? 'piece',
    price: product ? String(product.price_in_paise / 100) : '',
    gst_rate: product ? String(Number(product.gst_rate)) : '18',
  });
  const [error, setError] = useState('');
  // The company's units of measurement (CRM-42, Settings → Units); a unit no longer on the list stays on the product.
  const [units, setUnits] = useState<{ code: string; name: string }[] | null>(null);
  useEffect(() => {
    api<{ units: { code: string; name: string }[] }>('/units').then((r) => setUnits(r.units)).catch(() => setUnits([]));
  }, []);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  // One save at a time: a double click must not create two records.
  const [, once] = useOnce();
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const price = parseRupees(f.price);
    if (price === null) return setError('Enter the price in rupees');
    const body = { name: f.name, description: f.description || null, sku: f.sku || undefined, hsn_sac_code: f.hsn_sac_code || null, unit: f.unit || null, price_in_paise: price, gst_rate: Number(f.gst_rate) };
    try {
      if (product) await api(`/products/${product.id}`, { method: 'PUT', body });
      else await api('/products', { method: 'POST', body });
      onSaved(product ? 'Product saved.' : `${f.name} added.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
    }
  };
  return (
    <Modal title={product ? 'Edit product' : 'New product'} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void once(async () => save(e)); }} className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <Labeled label="Name" className="md:col-span-2"><input autoFocus required className={fieldClass} value={f.name} onChange={set('name')} /></Labeled>
        <Labeled label="Description" className="md:col-span-2"><input className={fieldClass} value={f.description} onChange={set('description')} /></Labeled>
        <Labeled label="Price (₹, before GST)"><input inputMode="decimal" required className={fieldClass} value={f.price} onChange={set('price')} /></Labeled>
        <Labeled label="GST rate">
          <select className={fieldClass} value={f.gst_rate} onChange={set('gst_rate')}>
            {GST_SLABS.map((g) => <option key={g} value={g}>{g}%</option>)}
          </select>
        </Labeled>
        <Labeled label="HSN (goods) or SAC (services)"><input inputMode="numeric" maxLength={8} className={fieldClass} value={f.hsn_sac_code} onChange={set('hsn_sac_code')} placeholder="5007" /></Labeled>
        <Labeled label="Unit">
          <select className={fieldClass} value={f.unit} onChange={set('unit')} disabled={units === null}>
            <option value="">No unit</option>
            {f.unit && units && !units.some((u) => u.code.toLowerCase() === f.unit.toLowerCase()) && <option value={f.unit}>{f.unit}</option>}
            {(units ?? []).map((u) => <option key={u.code} value={u.code}>{u.name === u.code ? u.code : `${u.name} (${u.code})`}</option>)}
          </select>
        </Labeled>
        <Labeled label="SKU (optional)"><input className={fieldClass} value={f.sku} onChange={set('sku')} placeholder="Made for you if empty" /></Labeled>
        {error && <p role="alert" className="text-sm text-danger-text md:col-span-2">{error}</p>}
        <div className="flex justify-between md:col-span-2">
          {product ? (
            <Button variant="danger" onClick={async () => { if (await confirmAction(`Remove ${product.name} from the catalog? Old invoices keep it.`)) { await api(`/products/${product.id}`, { method: 'DELETE' }); onSaved('Product removed.'); } }}>Remove</Button>
          ) : <span />}
          <Button type="submit" variant="primary">Save</Button>
        </div>
      </form>
    </Modal>
  );
}
