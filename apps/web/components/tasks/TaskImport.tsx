'use client';

import { useState } from 'react';
import { Button, Modal } from '@/components/ui';
import { api } from '@/lib/api';
import { downloadText, rowsToObjects, toCsv } from '@/lib/csv';
import type { CustomField } from '@/lib/custom-fields';
import { formatNumber, plural } from '@/lib/format';
import { readSheet } from '@/lib/sheet';
import { useOnce } from '@/lib/use-once';

const LIMIT = 1000;
const MAIN: Record<string, string[]> = {
  title: ['title', 'task', 'name'], description: ['description'], responsible: ['responsible', 'responsible person', 'assignee'], helpers: ['helpers', 'participants'], watchers: ['watchers', 'observers'],
  deadline: ['deadline', 'due date'], priority: ['priority'], status: ['status'], project: ['project'], tags: ['tags'], checklist: ['checklist'],
};
/** Columns of our own export that the app fills in itself. */
const OURS = ['number', 'created by', 'created', 'completed', 'linked to', 'planned hours', 'hours spent'];
interface Answer { created: number; errors: { row: number; message: string }[] }
type Row = Record<string, string | Record<string, string>>;

/** Tasks in from an Excel or CSV file (TSK-16). The file made by Export can come back as it is. */
export function TaskImport({ fields, onClose, onAdded }: { fields: CustomField[]; onClose: () => void; onAdded: () => void }) {
  const custom = fields.filter((f) => f.type !== 'record');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [name, setName] = useState('');
  const [unused, setUnused] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [limit, setLimit] = useState(false);
  const [result, setResult] = useState<Answer | null>(null);
  const [busy, once] = useOnce();

  const template = () => downloadText('tasks-template.csv', toCsv(
    ['Title', 'Description', 'Responsible', 'Participants', 'Observers', 'Deadline', 'Priority', 'Status', 'Project', 'Tags', 'Checklist', ...custom.map((f) => f.label)],
    [['Send the revised quote', 'With the new freight line', '', '', '', '31/12/2026 18:00', 'High', 'New', '', 'Sales, Quotes', 'Check the price; Send it', ...custom.map((f) => f.options[0]?.label ?? '')]],
  ));
  const read = async (file: File) => {
    setError(''); setLimit(false); setRows(null); setName(file.name);
    let cells: string[][];
    try {
      cells = await readSheet(file);
    } catch (err) {
      return setError(err instanceof Error ? err.message : 'This file could not be read.');
    }
    const names: Record<string, string[]> = { ...MAIN };
    for (const f of custom) names[f.code] = [f.label];
    const { objects, missing } = rowsToObjects(cells, names);
    if (missing.includes('title')) return setError('The first row must have a “Title” column. Download the template to see the layout.');
    if (!objects.length) return setError('The file has headings but no rows under them.');
    if (objects.length > LIMIT) {
      setLimit(true);
      return setError(`This file has ${formatNumber(objects.length)} rows. Up to ${formatNumber(LIMIT)} can be added at a time: split it and import each part.`);
    }
    const bare = (h: string) => h.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '');
    const known = new Set([...Object.values(names).flat(), ...OURS].map(bare));
    setUnused((cells[0] ?? []).filter((h) => h.trim() && !known.has(bare(h))));
    setRows(objects.map((o) => ({ ...Object.fromEntries(Object.keys(MAIN).map((k) => [k, o[k]])), custom: Object.fromEntries(custom.map((f) => [f.code, o[f.code]]).filter(([, v]) => v)) })));
  };
  const add = async () => {
    setError('');
    try {
      const r = await api<Answer>('/tasks/import', { method: 'POST', body: { rows } });
      setResult(r);
      if (r.created) onAdded();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The file could not be imported. Please try again.');
    }
  };
  return (
    <Modal title="Import tasks" onClose={onClose} wide>
      {!result ? (
        <>
          <p className="text-base text-ink-700">Use a sheet with a <span className="font-medium">Title</span> column and any of the others in the template. An Excel (.xlsx) or CSV file; the first sheet is read. Up to {formatNumber(LIMIT)} rows at a time.</p>
          <ul className="list-disc pl-5 text-sm text-ink-500">
            <li>People go by their name or email. With no responsible person, it is you.</li>
            <li>A deadline looks like 31/12/2026 18:00 or 31 Dec 2026. Without a time it is 7:00 pm.</li>
            <li>Separate several people or tags with commas, and checklist items with semicolons.</li>
          </ul>
          <div className="flex flex-wrap items-center gap-3">
            <Button size="sm" onClick={template}>Download template</Button>
            <input type="file" className="max-w-full text-base" accept=".csv,text/csv,.xlsx,.xls" aria-label="Choose an Excel or CSV file" disabled={busy} onClick={(e) => { e.currentTarget.value = ''; }} onChange={(e) => e.target.files?.[0] && void read(e.target.files[0])} />
          </div>
          {rows && (
            <div className="flex flex-col gap-1 rounded-md border border-line bg-surface-subtle p-3 text-base">
              <p><span className="font-medium">{name}</span>: {plural(rows.length, 'row')} ready.</p>
              <p className="truncate text-sm text-ink-500">First row: {String(rows[0].title as string)}</p>
              {unused.length > 0 && <p className="text-sm text-warning-strong">Not used, because no field has this name: {unused.join(', ')}.</p>}
            </div>
          )}
        </>
      ) : (
        <div role="status" className="flex flex-col gap-3 text-base">
          <p className="text-md font-semibold">{plural(result.created, 'task')} added.</p>
          {result.errors.length > 0 && (
            <>
              <p className="text-danger-text">{plural(result.errors.length, 'row')} could not be added. Correct {result.errors.length === 1 ? 'it' : 'them'} and import only {result.errors.length === 1 ? 'that row' : 'those rows'}: the others are here already.</p>
              <div className="max-h-64 overflow-y-auto rounded-md border border-line">
                <table className="w-full text-sm">
                  <thead><tr className="border-b border-line text-left text-ink-500"><th className="px-3 py-2 font-medium">Row</th><th className="px-3 py-2 font-medium">What to correct</th></tr></thead>
                  <tbody>{result.errors.map((e) => <tr key={e.row} className="border-b border-line-subtle"><td className="px-3 py-2">{e.row}</td><td className="px-3 py-2">{e.message}</td></tr>)}</tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}
      {error && <p role="alert" className={limit ? 'rounded-md border border-warning-line bg-warning-faint p-3 text-base text-warning-strong' : 'text-sm text-danger-text'}>{limit ? 'Limit reached. ' : ''}{error}</p>}
      <div className="flex justify-end gap-2 border-t border-line pt-3">
        {result ? <Button variant="primary" onClick={onClose}>Done</Button> : (
          <>
            <Button onClick={onClose} disabled={busy}>Cancel</Button>
            <Button variant="primary" disabled={!rows} loading={busy} onClick={() => void once(add)}>{rows ? `Add ${plural(rows.length, 'task')}` : 'Add tasks'}</Button>
          </>
        )}
      </div>
    </Modal>
  );
}
