'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Labeled, Modal, Skeleton, fieldBase, fieldClass, confirmAction } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { ExportMenu } from '@/components/crm/ExportMenu';
import { ProductPhoto } from '@/components/crm/ProductPhoto';
import { SheetImport, type SheetColumn } from '@/components/crm/SheetImport';
import { hasRight, useAccess } from '@/lib/access';
import { api } from '@/lib/api';
import { customPayload, useCustomFields } from '@/lib/custom-fields';
import { useCustomFieldNodes } from '@/components/crm/CustomFieldInputs';
import { LayoutFields } from '@/components/crm/LayoutFields';
import { downloadExport, type ExportFormat } from '@/lib/csv';
import { apiUpload } from '@/lib/documents';
import { parseRupees, rupees } from '@/lib/deals';
import { formatNumber } from '@/lib/format';
import { GST_SLABS } from '@/lib/invoices';
import { sectionTree, useSections, type Product, type SectionRow } from '@/lib/products';
import { ErrorState, StateBox } from '../tasks/task-ui';
import { SectionsDialog } from './sections-dialog';
import { useOnce } from '@/lib/use-once';

const PAGE = 100;
const MAX_PHOTO = 2 * 1024 * 1024;
const IMPORT_COLUMNS: SheetColumn[] = [
  { key: 'name', names: ['Name', 'Product', 'Item', 'Product name'], example: 'Raw silk' },
  { key: 'kind', names: ['Type', 'Goods or service'], example: 'Goods' },
  { key: 'sku', names: ['SKU', 'Code', 'Item code'], example: 'SILK-01' },
  { key: 'section', names: ['Section', 'Category', 'Folder'], example: 'Fabric / Silk' },
  { key: 'hsn', names: ['HSN/SAC', 'HSN', 'SAC', 'HSN code'], example: '5007' },
  { key: 'unit', names: ['Unit', 'UOM'], example: 'metre' },
  { key: 'price', names: ['Price', 'Rate', 'MRP', 'Selling price', 'Price (₹)'], example: '1200' },
  { key: 'gst', names: ['GST %', 'GST', 'GST rate', 'Tax'], example: '5' },
  { key: 'description', names: ['Description', 'Details'], example: '' },
];
const COST_COLUMN: SheetColumn = { key: 'purchase_price', names: ['Purchase price', 'Cost', 'Cost price'], example: '900' };
const IMPORT_HINTS = ['Prices are in rupees, before GST. The GST rate is a number such as 5 or 18.', 'A section goes by its name; for one inside another, write “Fabric / Silk”.', 'A product whose SKU is already in the catalogue is left out.'];
const IMPORT_NEEDS = ['name', 'price'];

/** Products and services with HSN/SAC, unit, price and GST rate, in sections and with a photo (CRM-09). What a person may do follows their role. */
export function CatalogView() {
  const access = useAccess();
  const productFields = useCustomFields('product');
  const may = (r: string) => hasRight(access, r);
  const [found, setFound] = useState<{ products: Product[]; total: number } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [typed, setTyped] = useState('');
  const [query, setQuery] = useState('');
  const [section, setSection] = useState('');
  const [take, setTake] = useState(PAGE);
  const [editing, setEditing] = useState<Product | 'new' | null>(null);
  const [importing, setImporting] = useState(false);
  const [managing, setManaging] = useState(false);
  const { data: sections, load: loadSections } = useSections();
  const tree = useMemo(() => sectionTree(sections?.sections ?? []), [sections]);
  const pathOf = (id: string | null) => tree.find((s) => s.id === id)?.path ?? '';

  useEffect(() => {
    const t = setTimeout(() => { setQuery(typed.trim()); setTake(PAGE); }, 250);
    return () => clearTimeout(t);
  }, [typed]);
  const qs = String(new URLSearchParams({ ...(query ? { q: query } : {}), ...(section ? { section } : {}) }));
  const load = useCallback(async () => {
    try {
      setFound(await api<{ products: Product[]; total: number }>(`/products?${qs}${qs ? '&' : ''}take=${take}`));
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, [qs, take]);
  useEffect(() => {
    // Loading data from the API when the page opens or a filter changes is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);
  // A section that was removed cannot stay chosen.
  const chosen = section && section !== 'none' && sections && !tree.some((s) => s.id === section) ? '' : section;
  if (chosen !== section) setSection(chosen);

  const products = found?.products ?? [];
  const filtered = !!query || !!section;
  const reload = () => { void load(); loadSections(); };
  const exportFile = async (format: ExportFormat) => {
    try {
      const note = await downloadExport('/products/export', qs, format);
      setNotice(note ? { ok: true, text: note } : null);
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'The file could not be made. Please try again.' });
    }
  };

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold">Catalog</h1>
          <p className="text-base text-ink-500">Products and services. Adding one to a quote fills its price, GST rate and HSN/SAC code.</p>
        </div>
        {may('catalog_view') && (
          <div className="flex flex-wrap gap-2">
            {may('catalog_import') && may('catalog_create') && <Button onClick={() => setImporting(true)}>Import</Button>}
            {may('catalog_export') && <ExportMenu onExport={exportFile} disabled={!products.length} />}
            {may('catalog_create') && <Button variant="primary" onClick={() => setEditing('new')}>New product</Button>}
          </div>
        )}
      </div>
      {notice && (
        <p role={notice.ok ? 'status' : 'alert'} className={cn('flex justify-between rounded-lg border p-3 text-base', notice.ok ? 'border-success-line bg-success-subtle' : 'border-danger-line bg-danger-faint text-danger-strong')}>
          {notice.text}
          <button type="button" aria-label="Dismiss" onClick={() => setNotice(null)} className="px-2">×</button>
        </p>
      )}
      {!error && (
        <div className="flex flex-wrap items-center gap-2">
          <input type="search" aria-label="Search products" placeholder="Search name, SKU, HSN" className={cn(fieldBase, 'w-72')} value={typed} onChange={(e) => setTyped(e.target.value)} />
          {tree.length > 0 && (
            <select aria-label="Section" className={cn(fieldBase, 'max-w-full')} value={section} onChange={(e) => { setSection(e.target.value); setTake(PAGE); }}>
              <option value="">All sections</option>
              <SectionOptions tree={tree} />
              <option value="none">No section</option>
            </select>
          )}
          {may('catalog_edit') && sections && <Button onClick={() => setManaging(true)}>{tree.length ? 'Sections' : 'Add sections'}</Button>}
        </div>
      )}
      {error ? (
        <ErrorState error={error} what="the product catalogue" onRetry={reload} />
      ) : !found ? (
        <div role="status" aria-label="Loading products" className="flex flex-col gap-2">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : products.length === 0 && !filtered ? (
        <StateBox title="No products yet" action={may('catalog_create') && <Button variant="primary" onClick={() => setEditing('new')}>Add a product</Button>}>
          Add what you sell once, with its HSN/SAC code and GST rate, and quotes fill in by themselves.
        </StateBox>
      ) : products.length === 0 ? (
        <StateBox title={query ? 'Nothing matches' : 'No products here yet'} action={<Button onClick={() => { setTyped(''); setQuery(''); setSection(''); }}>Show all products</Button>} />
      ) : (
        <>
          <div className="overflow-x-auto rounded-lg border border-line bg-surface">
            <table className="w-full text-sm">
              <thead className="bg-surface-subtle text-ink-500">
                <tr>
                  <th className="p-3 text-left">Product</th>
                  {tree.length > 0 && <th className="p-3 text-left">Section</th>}
                  <th className="p-3 text-left">SKU</th>
                  <th className="p-3 text-left">HSN/SAC</th>
                  <th className="p-3 text-right">Price</th>
                  <th className="p-3 text-right">GST</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {products.map((p) => (
                  <tr key={p.id} className="hover:bg-surface-subtle">
                    <td className="p-3">
                      <div className="flex items-center gap-3">
                        <ProductPhoto id={p.id} has={p.has_photo} name={p.name} />
                        <div>
                          <button type="button" className="text-left font-medium text-ink hover:underline" onClick={() => setEditing(p)}>{p.name}</button>
                          {p.kind === 'service' && <span className="ml-2 rounded-sm bg-surface-subtle px-1 text-xs text-ink-700">Service</span>}
                          {p.description && <p className="text-xs text-ink-500">{p.description}</p>}
                        </div>
                      </div>
                    </td>
                    {tree.length > 0 && <td className="p-3 text-ink-700">{pathOf(p.section_id) || '—'}</td>}
                    <td className="p-3 text-ink-700">{p.sku}</td>
                    <td className="p-3 text-ink-700">{p.hsn_sac_code ?? '—'}</td>
                    <td className="whitespace-nowrap p-3 text-right">{rupees(p.price_in_paise)}{p.unit ? ` / ${p.unit}` : ''}</td>
                    <td className="p-3 text-right">{Number(p.gst_rate)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex items-center gap-3">
            {found.total > products.length && take < 1000 && <Button onClick={() => setTake((n) => n + PAGE)}>Show more</Button>}
            <span className="text-sm text-ink-500">{formatNumber(products.length)} of {formatNumber(found.total)} products{found.total > 1000 && take >= 1000 ? '. Search or choose a section to see the others.' : ''}</span>
          </div>
        </>
      )}
      {editing && (
        <ProductForm
          product={editing === 'new' ? undefined : editing}
          tree={tree}
          section={section && section !== 'none' ? section : ''}
          may={may}
          onPhoto={reload}
          onClose={() => setEditing(null)}
          onSaved={(msg) => {
            setEditing(null);
            setNotice({ ok: true, text: msg });
            reload();
          }}
        />
      )}
      {importing && (
        <SheetImport
          title="Import products"
          noun="product"
          path="/products/import"
          columns={may('purchase_price') ? [...IMPORT_COLUMNS, COST_COLUMN] : IMPORT_COLUMNS}
          needs={IMPORT_NEEDS}
          custom={productFields}
          hints={IMPORT_HINTS}
          leftOut="the SKU is already in the catalogue"
          onClose={() => setImporting(false)}
          onAdded={(text) => { setNotice({ ok: true, text }); reload(); }}
        />
      )}
      {managing && sections && <SectionsDialog tree={tree} max={sections.max} onClose={() => setManaging(false)} onChanged={reload} />}
    </div>
  );
}

/** The sections as options, each one set in under the one it is in. */
function SectionOptions({ tree }: { tree: SectionRow[] }) {
  return tree.map((s) => <option key={s.id} value={s.id}>{'\u00a0\u00a0'.repeat(s.depth)}{s.name}</option>);
}

function ProductForm({ product, tree, section, may, onPhoto, onClose, onSaved }: { product?: Product; tree: SectionRow[]; section: string; may: (right: string) => boolean; onPhoto: () => void; onClose: () => void; onSaved: (msg: string) => void }) {
  // Each part of the form follows its own right; the server checks the same (CRM-09).
  const mayEdit = product ? may('catalog_edit') : true;
  const mayPrice = product ? may('catalog_price') : true;
  // A new product gets its photo together with the first save.
  const [photo, setPhoto] = useState<{ has: boolean; version: number; file: File | null }>({ has: product?.has_photo ?? false, version: 0, file: null });
  const mayPhoto = may('catalog_edit');
  const [f, setF] = useState({
    name: product?.name ?? '',
    kind: product?.kind ?? 'goods',
    description: product?.description ?? '',
    sku: product?.sku ?? '',
    hsn_sac_code: product?.hsn_sac_code ?? '',
    unit: product?.unit ?? 'piece',
    price: product ? String(product.price_in_paise / 100) : '',
    gst_rate: product ? String(Number(product.gst_rate)) : '18',
    section_id: product ? (product.section_id ?? '') : section,
  });
  const [custom, setCustom] = useState<Record<string, unknown>>(product?.custom ?? {});
  const fields = useCustomFields('product');
  const cust = useCustomFieldNodes('product', custom, setCustom);
  const [error, setError] = useState('');
  // The company's units of measurement (CRM-42, Settings → Units); a unit no longer on the list stays on the product.
  const [units, setUnits] = useState<{ code: string; name: string }[] | null>(null);
  useEffect(() => {
    api<{ units: { code: string; name: string }[] }>('/units').then((r) => setUnits(r.units)).catch(() => setUnits([]));
  }, []);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  // One save at a time: a double click must not create two records.
  const [busy, once] = useOnce();
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const price = parseRupees(f.price);
    if (price === null) return setError('Enter the price in rupees');
    const body = { name: f.name, kind: f.kind, description: f.description || null, sku: f.sku || undefined, hsn_sac_code: f.hsn_sac_code || null, unit: f.unit || null, price_in_paise: price, gst_rate: Number(f.gst_rate), section_id: f.section_id || null, ...(mayEdit && fields?.length ? { custom: customPayload(fields, custom) } : {}) };
    try {
      if (product) await api(`/products/${product.id}`, { method: 'PUT', body });
      else {
        const made = await api<{ id: string }>('/products', { method: 'POST', body });
        if (photo.file) {
          try {
            await apiUpload(`/products/${made.id}/photo`, photo.file);
          } catch (err) {
            return onSaved(`${f.name} added, but not its photo: ${err instanceof Error ? err.message : 'it could not be saved'}`);
          }
        }
      }
      onSaved(product ? 'Product saved.' : `${f.name} added.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
    }
  };
  const choosePhoto = async (file: File) => {
    setError('');
    if (file.size > MAX_PHOTO) return setError('Keep the photo under 2 MB');
    if (!product) return setPhoto({ ...photo, file });
    try {
      await apiUpload(`/products/${product.id}/photo`, file);
      setPhoto((p) => ({ ...p, has: true, version: p.version + 1 }));
      onPhoto();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The photo could not be saved');
    }
  };
  const removePhoto = async () => {
    if (!product) return setPhoto({ ...photo, file: null });
    try {
      await api(`/products/${product.id}/photo`, { method: 'DELETE' });
      setPhoto((p) => ({ ...p, has: false, version: p.version + 1 }));
      onPhoto();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The photo could not be removed');
    }
  };
  return (
    <Modal title={!product ? 'New product' : mayEdit || mayPrice ? 'Edit product' : 'Product'} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void once(async () => save(e)); }} className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="md:col-span-2">
          <LayoutFields
            entity="product"
            nodes={{
              name: { wide: true, node: <Labeled label="Name"><input autoFocus required disabled={!mayEdit} className={fieldClass} value={f.name} onChange={set('name')} /></Labeled> },
              kind: { node: <Labeled label="Type">
          <select disabled={!mayEdit} className={fieldClass} value={f.kind} onChange={set('kind')}>
            <option value="goods">Goods</option>
            <option value="service">Service</option>
          </select>
        </Labeled> },
              description: { wide: true, node: <Labeled label="Description"><input disabled={!mayEdit} className={fieldClass} value={f.description} onChange={set('description')} /></Labeled> },
              price: { node: <Labeled label="Price (₹, before GST)"><input inputMode="decimal" required disabled={!mayPrice} className={fieldClass} value={f.price} onChange={set('price')} /></Labeled> },
              gst_rate: { node: <Labeled label="GST rate">
          <select disabled={!mayEdit} className={fieldClass} value={f.gst_rate} onChange={set('gst_rate')}>
            {GST_SLABS.map((g) => <option key={g} value={g}>{g}%</option>)}
          </select>
        </Labeled> },
              hsn_sac_code: { node: <Labeled label="HSN (goods) or SAC (services)"><input inputMode="numeric" maxLength={8} disabled={!mayEdit} className={fieldClass} value={f.hsn_sac_code} onChange={set('hsn_sac_code')} placeholder="5007" /></Labeled> },
              unit: { node: <Labeled label="Unit">
          <select disabled={!mayEdit || units === null} className={fieldClass} value={f.unit} onChange={set('unit')} >
            <option value="">No unit</option>
            {f.unit && units && !units.some((u) => u.code.toLowerCase() === f.unit.toLowerCase()) && <option value={f.unit}>{f.unit}</option>}
            {(units ?? []).map((u) => <option key={u.code} value={u.code}>{u.name === u.code ? u.code : `${u.name} (${u.code})`}</option>)}
          </select>
        </Labeled> },
              sku: { node: <Labeled label="SKU (optional)"><input disabled={!mayEdit} className={fieldClass} value={f.sku} onChange={set('sku')} placeholder="Made for you if empty" /></Labeled> },
              ...(tree.length > 0 && { section_id: { node: <Labeled label="Section">
            <select disabled={!mayEdit} className={fieldClass} value={f.section_id} onChange={set('section_id')}>
              <option value="">No section</option>
              <SectionOptions tree={tree} />
            </select>
          </Labeled> } }),
              ...((mayPhoto || photo.has) && {
                photo: {
                  wide: true,
                  node: (
                    <div className="flex flex-wrap items-center gap-3">
            <ProductPhoto key={photo.version} id={product?.id ?? ''} has={photo.has} name={f.name || 'the product'} version={photo.version} className="h-16 w-16" />
            <div className="flex min-w-48 flex-1 flex-col gap-1">
              <span className="text-base font-medium">Photo</span>
              {mayPhoto && (
                <>
                  <span className="text-xs text-ink-500">PNG or JPEG, up to 2 MB.</span>
                  <span className="flex flex-wrap items-center gap-2">
                    <input type="file" accept="image/png,image/jpeg" aria-label="Choose a photo" className="min-w-0 max-w-full" disabled={busy} onChange={(e) => { const file = e.target.files?.[0]; if (product) e.target.value = ''; if (file) void once(() => choosePhoto(file)); }} />
                    {photo.has && <Button size="sm" disabled={busy} onClick={() => void once(removePhoto)}>Remove photo</Button>}
                  </span>
                </>
              )}
            </div>
          </div>
                  ),
                },
              }),
            }}
            customNodes={mayEdit ? cust.nodes : Object.fromEntries(Object.entries(cust.nodes).map(([k, n]) => [k, { ...n, node: <fieldset disabled>{n.node}</fieldset> }]))}
            mustShow={cust.mustShow}
          />
        </div>
        {error && <p role="alert" className="text-sm text-danger-text md:col-span-2">{error}</p>}
        <div className="flex justify-between md:col-span-2">
          {product && may('catalog_delete') ? (
            <Button
              variant="danger"
              onClick={async () => {
                if (!(await confirmAction(`Remove ${product.name} from the catalog? Old invoices keep it.`))) return;
                try {
                  await api(`/products/${product.id}`, { method: 'DELETE' });
                  onSaved('Product removed.');
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'Could not remove the product');
                }
              }}
            >
              Remove
            </Button>
          ) : <span />}
          {mayEdit || mayPrice ? <Button type="submit" variant="primary" disabled={busy}>Save</Button> : <Button onClick={onClose}>Close</Button>}
        </div>
      </form>
    </Modal>
  );
}
