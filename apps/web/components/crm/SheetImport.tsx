'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { Button, Modal } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { downloadText, rowsToObjects, toCsv } from '@/lib/csv';
import type { CustomField } from '@/lib/custom-fields';
import { formatNumber, plural } from '@/lib/format';
import { readSheet } from '@/lib/sheet';

const LIMIT = 5000;
const SHOWN = 200;
const EXAMPLE: Partial<Record<CustomField['type'], string>> = { text: 'Any text', number: '10', money: '25000', date: '31-12-2026', datetime: '31-12-2026 10:00', boolean: 'Yes', address: '12 MG Road, Pune', url: 'example.in' };
const bare = (h: string) => h.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '');

export interface SheetColumn {
  key: string;
  /** What the column can be called in a sheet; the first one is the heading of our own export and template. */
  names: string[];
  /** The value in the template's example row. Without it the column is not in the template. */
  example?: string;
}
interface Answer {
  created: number;
  skipped: { row: number; name: string }[];
  errors: { row: number; message: string }[];
  /** A sentence about what else was made, such as new contacts. */
  note?: string;
}

/**
 * Adds records from an Excel or CSV file (CRM-34): the headings are matched to the columns by name, the server checks each row, and the
 * rows that could not go in are listed with the reason. Used for deals, companies and products. The file made by Export comes in as it is.
 */
export function SheetImport({ title, noun, nouns, path, columns, needs, custom = [], ours = [], hints, skipLabel, leftOut, children, body, onClose, onAdded }: {
  title: string;
  noun: string;
  nouns?: string;
  path: string;
  columns: SheetColumn[];
  /** The keys of the columns a sheet must have. */
  needs: string[];
  custom?: CustomField[] | null;
  /** Headings of our export that the app fills in by itself, left out without a word. */
  ours?: string[];
  hints: string[];
  /** The choice to leave out what is here already; without it that is always done. */
  skipLabel?: string;
  leftOut: string;
  children?: ReactNode;
  body?: Record<string, unknown>;
  onClose: () => void;
  onAdded: (message: string) => void;
}) {
  const [file, setFile] = useState<{ name: string; cells: string[][] } | null>(null);
  const [skip, setSkip] = useState(true);
  const [error, setError] = useState<{ text: string; limit?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Answer | null>(null);
  const many = nouns ?? `${noun}s`;
  const count = (n: number) => `${formatNumber(n)} ${n === 1 ? noun : many}`;

  const planned = useMemo((): { problem: string; limit?: boolean } | { rows: Record<string, unknown>[]; unused: string[]; first: string } | null => {
    if (!file) return null;
    // A link to a record cannot be told apart by its name in a sheet. A column of ours keeps its first name; its other names go to a
    // custom field that is called that.
    const fixed = new Set(columns.map((c) => bare(c.names[0])));
    const own = (custom ?? []).filter((f) => f.type !== 'record' && !fixed.has(bare(f.label)));
    const labels = new Set(own.map((f) => bare(f.label)));
    const names: Record<string, string[]> = Object.fromEntries(columns.map((c) => [c.key, c.names.filter((n) => !labels.has(bare(n)))]));
    for (const f of own) names[f.code] = [f.label];
    const { objects, missing } = rowsToObjects(file.cells, names);
    const lacking = needs.filter((k) => missing.includes(k)).map((k) => `“${columns.find((c) => c.key === k)!.names[0]}”`);
    if (lacking.length) return { problem: `The first row needs ${lacking.length === 1 ? 'a column' : 'columns'} called ${lacking.join(' and ')}. Download the template to see the layout.` };
    if (!objects.length) return { problem: 'The file has headings but no rows under them.' };
    if (objects.length > LIMIT) return { limit: true, problem: `This file has ${formatNumber(objects.length)} rows. Up to ${formatNumber(LIMIT)} can be added at a time: split it and import each part.` };
    const known = new Set([...Object.values(names).flat(), ...ours].map(bare));
    return {
      unused: (file.cells[0] ?? []).filter((h) => h.trim() && !known.has(bare(h))),
      first: Object.values(objects[0]).filter(Boolean).join(' · '),
      rows: objects.map((o) => ({
        ...Object.fromEntries(columns.map((c) => [c.key, o[c.key]]).filter(([, v]) => v)),
        ...(own.length ? { custom: Object.fromEntries(own.map((f) => [f.code, o[f.code]]).filter(([, v]) => v)) } : {}),
      })),
    };
  }, [file, columns, custom, needs, ours]);
  const ready = planned && 'rows' in planned ? planned : null;
  const problem = planned && 'problem' in planned ? { text: planned.problem, limit: planned.limit } : error;

  const template = () => {
    const shown = columns.filter((c) => c.example !== undefined);
    const own = (custom ?? []).filter((f) => f.type !== 'record');
    downloadText(
      `${many.replace(/\s+/g, '-')}-template.csv`,
      toCsv([...shown.map((c) => c.names[0]), ...own.map((f) => f.label)], [[...shown.map((c) => c.example!), ...own.map((f) => (f.type === 'list' || f.type === 'multilist' ? f.options[0]?.label : EXAMPLE[f.type]) ?? '')]]),
    );
  };
  const read = async (chosen: File) => {
    // Whatever goes wrong below, the file chosen before this one must not stay ready to import.
    setFile(null);
    setError(null);
    try {
      setFile({ name: chosen.name, cells: await readSheet(chosen) });
    } catch (err) {
      setError({ text: err instanceof Error ? err.message : 'This file could not be read.' });
    }
  };
  const add = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<Answer>(path, { method: 'POST', body: { rows: ready.rows, skip_existing: skip, ...body } });
      setResult(r);
      onAdded(`${count(r.created)} imported.${r.note ? ` ${r.note}` : ''}`);
      if (!r.errors.length && !r.skipped.length) onClose();
    } catch (err) {
      setError({ text: err instanceof Error ? err.message : 'The file could not be imported. Please try again.', limit: err instanceof ApiError && err.status === 402 });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={title} onClose={onClose} wide>
      {!result && (
        <>
          <p className="text-base text-ink-700">
            Use an Excel (.xlsx) or CSV file with the headings in its first row; the first sheet is read. It can have these columns: {columns.filter((c) => c.example !== undefined).map((c) => c.names[0]).join(', ')}{custom?.length ? ' and your own fields' : ''}. Up to {formatNumber(LIMIT)} rows at a time.
          </p>
          <ul className="list-disc pl-5 text-sm text-ink-500">{hints.map((h) => <li key={h}>{h}</li>)}</ul>
          {children}
          <div className="flex flex-wrap items-center gap-3">
            <Button size="sm" onClick={template}>Download template</Button>
            <input type="file" className="max-w-full text-base" accept=".csv,text/csv,.xlsx,.xls" aria-label="Choose an Excel or CSV file" disabled={busy} onClick={(e) => { e.currentTarget.value = ''; }} onChange={(e) => e.target.files?.[0] && void read(e.target.files[0])} />
          </div>
        </>
      )}
      {ready && !result && (
        <div className="flex flex-col gap-2 rounded-md border border-line bg-surface-subtle p-3 text-base">
          <p><span className="font-medium">{file?.name}</span>: {plural(ready.rows.length, 'row')} ready.</p>
          <p className="break-words text-sm text-ink-500">First row: {ready.first || 'empty'}</p>
          {ready.unused.length > 0 && <p className="text-sm text-warning-strong">These columns are not used: {ready.unused.join(', ')}.</p>}
          {skipLabel && (
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={skip} onChange={(e) => setSkip(e.target.checked)} />
              {skipLabel}
            </label>
          )}
        </div>
      )}
      {problem && !result && (
        <p role="alert" className={problem.limit ? 'rounded-md border border-warning-line bg-warning-faint p-3 text-base text-warning-strong' : 'text-sm text-danger-text'}>
          {problem.limit ? 'Limit reached. ' : ''}{problem.text}
        </p>
      )}
      {result && (
        <div role="status" className="flex flex-col gap-3 text-base">
          <p className="text-md font-semibold">{count(result.created)} imported.</p>
          {result.note && <p className="text-ink-700">{result.note}</p>}
          {result.skipped.length > 0 && (
            <p className="text-ink-700">
              {plural(result.skipped.length, 'row')} left out because {leftOut}: {result.skipped.slice(0, 20).map((s) => `${s.name} (row ${s.row})`).join(', ')}{result.skipped.length > 20 ? ' and more' : ''}.
            </p>
          )}
          {result.errors.length > 0 && (
            <div className="flex flex-col gap-2">
              <p className="text-danger-text">{plural(result.errors.length, 'row')} could not be added. Correct {result.errors.length === 1 ? 'it' : 'them'} in the sheet and import {result.errors.length === 1 ? 'it' : 'them'} again.</p>
              <ul className="max-h-64 overflow-y-auto rounded-md border border-line px-3 py-2 text-sm">
                {result.errors.slice(0, SHOWN).map((e) => <li key={e.row} className="py-1">Row {e.row}: {e.message}</li>)}
              </ul>
              {result.errors.length > SHOWN && <p className="text-sm text-ink-500">The first {SHOWN} are listed.</p>}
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
            <Button variant="primary" disabled={!ready || custom === null || busy} onClick={() => void add()}>{busy ? 'Importing…' : ready ? `Import ${plural(ready.rows.length, 'row')}` : 'Import'}</Button>
          </>
        )}
      </div>
    </Modal>
  );
}
