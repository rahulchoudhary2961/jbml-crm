'use client';

import { useState } from 'react';
import { Button, Modal } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { downloadText, rowsToObjects, toCsv } from '@/lib/csv';
import { readSheet } from '@/lib/sheet';
import type { CustomField } from '@/lib/custom-fields';
import type { RecordType } from '@/lib/record-types';

const LIMIT = 5000;
const SHOWN = 20;
const MAIN = ['title', 'stage', 'owner', 'amount'] as const;
/** Columns an exported file has that are filled in by the app, so they are left out without a warning. */
const OURS = ['created', 'changed', 'added by', 'changed by'];
const EXAMPLE: Partial<Record<CustomField['type'], string>> = { text: 'Any text', number: '10', money: '25000', date: '31-12-2026', datetime: '31-12-2026 10:00', boolean: 'Yes', address: '12 MG Road, Pune', url: 'example.in' };

interface Row { title: string; stage: string; owner: string; amount: string; custom: Record<string, string> }
interface Answer { created: number; skipped: { row: number; title: string }[]; errors: { row: number; message: string }[] }
const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-IN')} ${n === 1 ? one : many}`;

/** Adds items of a record type from an Excel or CSV file (CRM-47). The file made by Export can be brought in again as it is. */
export function ItemImport({ type, fields, onClose, onAdded }: { type: RecordType; fields: CustomField[]; onClose: () => void; onAdded: (message: string) => void }) {
  // A link to a record cannot be told apart by its name in a sheet.
  const custom = fields.filter((f) => f.type !== 'record');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [fileName, setFileName] = useState('');
  const [unused, setUnused] = useState<string[]>([]);
  const [skip, setSkip] = useState(true);
  const [error, setError] = useState('');
  const [limit, setLimit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Answer | null>(null);

  const template = () => {
    const example = custom.map((f) => (f.type === 'list' || f.type === 'multilist' ? f.options[0]?.label : EXAMPLE[f.type]) ?? '');
    downloadText(`${type.name.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')}-template.csv`, toCsv(['Title', 'Stage', 'Owner', 'Amount (₹)', ...custom.map((f) => f.label)], [['An example', type.stages[0]?.name, '', '50000', ...example]]));
  };

  const read = async (file: File) => {
    setError('');
    setLimit(false);
    setResult(null);
    setRows(null);
    setFileName(file.name);
    let cells: string[][];
    try {
      cells = await readSheet(file);
    } catch (err) {
      return setError(err instanceof Error ? err.message : 'This file could not be read.');
    }
    const names: Record<string, string[]> = {
      title: ['title', 'name'],
      stage: ['stage', 'status'],
      owner: ['owner', 'responsible', 'responsible person'],
      amount: ['amount', 'amount (₹)', 'amount (rs)', 'amount (inr)', 'value'],
    };
    // A custom field's own name wins over the other names a main column goes by ("Status", "Value").
    const labels = custom.map((f) => f.label.trim().toLowerCase());
    for (const k of MAIN) names[k] = names[k].filter((n, i) => i === 0 || !labels.includes(n));
    for (const f of custom) names[f.code] = [f.label];
    const { objects, missing } = rowsToObjects(cells, names);
    if (missing.includes('title')) return setError('The first row must have a “Title” column. Download the template to see the layout.');
    if (!objects.length) return setError('The file has headings but no rows under them.');
    if (objects.length > LIMIT) {
      setLimit(true);
      return setError(`This file has ${objects.length.toLocaleString('en-IN')} rows. Up to ${LIMIT.toLocaleString('en-IN')} can be added at a time: split it and import each part.`);
    }
    const bare = (h: string) => h.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '');
    const known = new Set([...Object.values(names).flat(), ...OURS].map(bare));
    setUnused((cells[0] ?? []).filter((h) => h.trim() && !known.has(bare(h))));
    setRows(objects.map((o) => ({ title: o.title, stage: o.stage, owner: o.owner, amount: o.amount, custom: Object.fromEntries(custom.map((f) => [f.code, o[f.code]]).filter(([, v]) => v)) as Record<string, string> })));
  };

  const add = async () => {
    if (!rows) return;
    setBusy(true);
    setError('');
    try {
      const r = await api<Answer>(`/record-types/${type.id}/import`, { method: 'POST', body: { rows, skip_existing: skip } });
      setResult(r);
      onAdded(`${count(r.created, 'item')} added.`);
      if (!r.errors.length && !r.skipped.length) onClose();
    } catch (err) {
      setError(err instanceof ApiError || err instanceof Error ? err.message : 'The file could not be imported. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`Import into ${type.name}`} onClose={onClose} wide>
      {!result && (
        <>
          <p className="text-base text-ink-700">
            Use a sheet with a <span className="font-medium">Title</span> column, and any of Stage, Owner, Amount and your own fields. An Excel (.xlsx) or CSV file; the first sheet is read. Up to {LIMIT.toLocaleString('en-IN')} rows at a time.
          </p>
          <ul className="list-disc pl-5 text-sm text-ink-500">
            <li>Stage and choices go by their name. With no stage, the item starts in “{type.stages[0]?.name}”.</li>
            <li>Owner is a colleague&apos;s name or email. With no owner, it is you.</li>
            <li>Dates look like 31-12-2026, and amounts are in rupees.</li>
          </ul>
          <div className="flex flex-wrap items-center gap-3">
            <Button size="sm" onClick={template}>Download template</Button>
            <input type="file" className="text-base" accept=".csv,text/csv,.xlsx,.xls" aria-label="Choose an Excel or CSV file" disabled={busy} onClick={(e) => { e.currentTarget.value = ''; }} onChange={(e) => e.target.files?.[0] && void read(e.target.files[0])} />
          </div>
        </>
      )}
      {rows && !result && (
        <div className="flex flex-col gap-2 rounded-md border border-line bg-surface-subtle p-3 text-base">
          <p><span className="font-medium">{fileName}</span>: {count(rows.length, 'row')} ready.</p>
          <p className="truncate text-sm text-ink-500">First row: {[rows[0].title, rows[0].stage, rows[0].owner, rows[0].amount, ...Object.values(rows[0].custom)].filter(Boolean).join(' · ')}</p>
          {unused.length > 0 && <p className="text-sm text-warning-strong">Not used, because no field has this name: {unused.join(', ')}.</p>}
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={skip} onChange={(e) => setSkip(e.target.checked)} />
            Leave out rows whose title is already here
          </label>
        </div>
      )}
      {error && <p role="alert" className={limit ? 'rounded-md border border-warning-line bg-warning-faint p-3 text-base text-warning-strong' : 'text-sm text-danger-text'}>{limit ? 'Limit reached. ' : ''}{error}</p>}
      {result && (
        <div role="status" className="flex flex-col gap-3 text-base">
          <p className="text-md font-semibold">{count(result.created, 'item')} added.</p>
          {result.skipped.length > 0 && (
            <p className="text-ink-700">
              {count(result.skipped.length, 'row')} left out because the title is already here: {result.skipped.slice(0, SHOWN).map((s) => `“${s.title}” (row ${s.row})`).join(', ')}{result.skipped.length > SHOWN ? ' and more' : ''}.
            </p>
          )}
          {result.errors.length > 0 && (
            <div className="flex flex-col gap-2">
              <p className="text-danger-text">{count(result.errors.length, 'row')} could not be added. Correct {result.errors.length === 1 ? 'it' : 'them'} in the sheet and import it again: what is already here is left out.</p>
              <div className="max-h-64 overflow-y-auto rounded-md border border-line">
                <table className="w-full border-collapse text-sm">
                  <thead><tr className="border-b border-line text-left text-ink-500"><th className="px-3 py-2 font-medium">Row</th><th className="px-3 py-2 font-medium">What to correct</th></tr></thead>
                  <tbody>
                    {result.errors.slice(0, 200).map((e) => (
                      <tr key={e.row} className="border-b border-line-subtle"><td className="px-3 py-2">{e.row}</td><td className="px-3 py-2">{e.message}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {result.errors.length > 200 && <p className="text-sm text-ink-500">The first 200 are listed.</p>}
            </div>
          )}
        </div>
      )}
      <div className="flex justify-end gap-2 border-t border-line pt-3">
        {result ? (
          <Button variant="primary" onClick={onClose}>Done</Button>
        ) : (
          <>
            <Button onClick={onClose} disabled={busy}>Cancel</Button>
            <Button variant="primary" disabled={!rows || busy} onClick={() => void add()}>{busy ? 'Adding…' : rows ? `Add ${count(rows.length, 'item')}` : 'Add items'}</Button>
          </>
        )}
      </div>
    </Modal>
  );
}
