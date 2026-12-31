'use client';

import { useState } from 'react';
import { Button, Modal } from '@/components/ui';
import { api } from '@/lib/api';
import { downloadText, rowsToObjects, toCsv } from '@/lib/csv';
import { plural } from '@/lib/format';
import { readSheet } from '@/lib/sheet';
import { useOnce } from '@/lib/use-once';

const LIMIT = 500;
const COLUMNS = { name: ['department', 'name', 'department name'], under: ['under', 'parent', 'parent department'], head: ['head', 'department head'], people: ['people', 'members', 'employees'] };
type Row = Record<keyof typeof COLUMNS, string>;
interface Answer<D> { created: number; updated: number; errors: { row: number; message: string }[]; departments: D[] }

/** Departments in from an Excel or CSV file (ADM-07). All the rows go in, or none does. */
export function DepartmentImport<D>({ onClose, onSaved }: { onClose: () => void; onSaved: (d: D[]) => void }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [name, setName] = useState('');
  const [unused, setUnused] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [limit, setLimit] = useState(false);
  const [result, setResult] = useState<Answer<D> | null>(null);
  const [busy, once] = useOnce();
  const failed = !!result?.errors.length;

  const template = () => downloadText('departments-template.csv', toCsv(['Department', 'Under', 'Head', 'People'], [['Sales', '', '', ''], ['North team', 'Sales', '', '']]));
  const read = async (file: File) => {
    setError(''); setLimit(false); setRows(null); setResult(null); setName(file.name);
    let cells: string[][];
    try {
      cells = await readSheet(file);
    } catch (err) {
      return setError(err instanceof Error ? err.message : 'This file could not be read.');
    }
    const { objects, missing } = rowsToObjects(cells, COLUMNS);
    if (missing.includes('name')) return setError('The first row must have a “Department” column. Download the template to see the layout.');
    if (!objects.length) return setError('The file has headings but no rows under them.');
    if (objects.length > LIMIT) {
      setLimit(true);
      return setError(`This file has ${objects.length} rows. Up to ${LIMIT} can be imported at a time.`);
    }
    const bare = (h: string) => h.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '');
    const known = new Set(Object.values(COLUMNS).flat().map(bare));
    setUnused((cells[0] ?? []).filter((h) => h.trim() && !known.has(bare(h))));
    setRows(objects);
  };
  const add = async () => {
    setError('');
    try {
      const r = await api<Answer<D>>('/departments/import', { method: 'POST', body: { rows } });
      setResult(r);
      // The same rows would be refused again: a corrected file has to be chosen.
      if (r.errors.length) setRows(null);
      else onSaved(r.departments);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The file could not be imported. Please try again.');
    }
  };
  return (
    <Modal title="Import departments" onClose={onClose} wide>
      {result && !failed ? (
        <p role="status" className="text-md font-semibold">{plural(result.created, 'department')} added, {result.updated} changed.</p>
      ) : (
        <>
          <p className="text-base text-ink-700">Use a sheet with a <span className="font-medium">Department</span> column, and Under, Head and People if you have them. An Excel (.xlsx) or CSV file; the first sheet is read. Up to {LIMIT} rows at a time.</p>
          <ul className="list-disc pl-5 text-sm text-ink-500">
            <li>A department that is already here is updated. A blank cell leaves it as it is.</li>
            <li>People go by their name or email, separated by commas or semicolons. Someone listed leaves their other department; nobody else is taken out.</li>
          </ul>
          <div className="flex flex-wrap items-center gap-3">
            <Button size="sm" onClick={template}>Download template</Button>
            <input type="file" className="max-w-full text-base" accept=".csv,text/csv,.xlsx,.xls" aria-label="Choose an Excel or CSV file" disabled={busy} onClick={(e) => { e.currentTarget.value = ''; }} onChange={(e) => e.target.files?.[0] && void read(e.target.files[0])} />
          </div>
          {rows && (
            <div className="flex flex-col gap-1 rounded-md border border-line bg-surface-subtle p-3 text-base">
              <p><span className="font-medium">{name}</span>: {plural(rows.length, 'row')} ready.</p>
              {unused.length > 0 && <p className="text-sm text-warning-strong">Not used, because no column has this name: {unused.join(', ')}.</p>}
            </div>
          )}
          {failed && (
            <div role="alert" className="flex flex-col gap-2">
              <p className="text-base text-danger-text">Nothing was imported. Correct {result.errors.length === 1 ? 'this' : 'these'} and choose the file again.</p>
              <div className="max-h-64 overflow-y-auto rounded-md border border-line">
                <table className="w-full text-sm">
                  <thead><tr className="border-b border-line text-left text-ink-500"><th className="px-3 py-2 font-medium">Row</th><th className="px-3 py-2 font-medium">What to correct</th></tr></thead>
                  <tbody>{result.errors.map((e, i) => <tr key={i} className="border-b border-line-subtle"><td className="px-3 py-2">{e.row}</td><td className="px-3 py-2">{e.message}</td></tr>)}</tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
      {error && <p role="alert" className={limit ? 'rounded-md border border-warning-line bg-warning-faint p-3 text-base text-warning-strong' : 'text-sm text-danger-text'}>{limit ? 'Limit reached. ' : ''}{error}</p>}
      <div className="flex justify-end gap-2 border-t border-line pt-3">
        {result && !failed ? <Button variant="primary" onClick={onClose}>Done</Button> : (
          <>
            <Button onClick={onClose} disabled={busy}>Cancel</Button>
            <Button variant="primary" disabled={!rows} loading={busy} onClick={() => void once(add)}>{rows ? `Import ${plural(rows.length, 'department')}` : 'Import'}</Button>
          </>
        )}
      </div>
    </Modal>
  );
}
