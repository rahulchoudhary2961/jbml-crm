'use client';

import { useMemo, useState } from 'react';
import { Button, Modal } from '@/components/ui';
import { api } from '@/lib/api';
import { downloadText, otherPoints, rowsToObjects, toCsv } from '@/lib/csv';
import { useCustomFields, type CustomField } from '@/lib/custom-fields';
import { detailSheetColumns, useDetailTemplates } from '@/lib/detail-templates';
import { formatNumber, plural } from '@/lib/format';
import { readSheet } from '@/lib/sheet';

const LIMIT = 5000;
const SHOWN = 200;
/** What each detail of a person can be called in a sheet. The first name of each is the one our own export uses. */
const NAMES = {
  first_name: ['first name', 'firstname'],
  last_name: ['last name', 'lastname', 'surname'],
  name: ['name', 'full name', 'contact name'],
  company: ['company', 'company name', 'organisation', 'organization', 'firm'],
  title: ['title', 'job title', 'designation'],
  department: ['department', 'dept'],
  phone: ['phone', 'mobile', 'phone number', 'mobile number', 'whatsapp'],
  phone2: ['phone 2', 'second phone', 'mobile 2', 'alternate phone', 'alternate mobile', 'alternate number'],
  other_phones: ['other phones', 'other phone'],
  email: ['email', 'email address', 'e-mail'],
  email2: ['email 2', 'second email', 'alternate email'],
  other_emails: ['other emails', 'other email'],
  source: ['source', 'contact source'],
};
type Key = keyof typeof NAMES;
/** Columns of an exported file that the app fills in by itself, so they are left out without a word. */
const OURS = ['owner', 'created'];
const EXAMPLE: Partial<Record<CustomField['type'], string>> = { text: 'Any text', number: '10', money: '25000', date: '31-12-2026', datetime: '31-12-2026 10:00', boolean: 'Yes', address: '12 MG Road, Pune', url: 'example.in' };
const bare = (h: string) => h.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '');

interface Row {
  name: string;
  first_name: string;
  last_name: string;
  company: string;
  title: string;
  department: string;
  source: string;
  phone: string;
  phones: string[];
  email: string;
  emails: string[];
  custom: Record<string, string>;
  /** The kind of client and its legal details, by the names the server knows them by. */
  [detail: string]: unknown;
}
interface Answer {
  created: number;
  companies_created: number;
  errors: { row: number; message: string }[];
  duplicates?: { row: number; name: string }[];
}
type Plan = { problem: string; limit?: boolean } | { rows: Row[]; unused: string[] };

/** Matches the sheet's headings to the fields of a person, and says what is wrong with the file as a whole. */
function plan(cells: string[][], custom: CustomField[], details: { key: string; names: string[] }[]): Plan {
  // Two columns with one heading cannot be told apart: a detail of the person keeps the name our export gives it. Its other names
  // ("Phone 2", "Designation") go to a custom field that is called that.
  const fixed = new Set((Object.keys(NAMES) as Key[]).filter((k) => k !== 'phone2' && k !== 'email2').map((k) => bare(NAMES[k][0])));
  const own = custom.filter((f) => !fixed.has(bare(f.label)));
  const labels = new Set(own.map((f) => bare(f.label)));
  const names: Record<string, string[]> = {};
  for (const k of Object.keys(NAMES) as Key[]) names[k] = NAMES[k].filter((n) => !labels.has(bare(n)));
  for (const f of own) names[f.code] = [f.label];
  for (const d of details) names[d.key] = d.names.filter((n, i) => i === 0 || !labels.has(bare(n)));
  const { objects, missing } = rowsToObjects(cells, names);
  if (missing.includes('name') && missing.includes('first_name')) return { problem: 'The first row needs a “Name” or “First name” column. Download the template to see the layout.' };
  if (!objects.length) return { problem: 'The file has headings but no rows under them.' };
  if (objects.length > LIMIT) return { limit: true, problem: `This file has ${formatNumber(objects.length)} rows. Up to ${formatNumber(LIMIT)} can be added at a time: split it and import each part.` };
  const known = new Set([...Object.values(names).flat(), ...OURS].map(bare));
  return {
    unused: (cells[0] ?? []).filter((h) => h.trim() && !known.has(bare(h))),
    rows: objects.map((o) => {
      // The Phone cell may hold several numbers; the first one is the primary.
      const [phone = '', ...morePhones] = otherPoints(o.phone);
      const [email = '', ...moreEmails] = otherPoints(o.email);
      return {
        name: o.name, first_name: o.first_name, last_name: o.last_name, company: o.company, title: o.title, department: o.department, source: o.source,
        phone, phones: [...morePhones, ...otherPoints(o.phone2, o.other_phones)],
        email, emails: [...moreEmails, ...otherPoints(o.email2, o.other_emails)],
        ...Object.fromEntries(details.map((d) => [d.key, o[d.key]]).filter(([, v]) => v)),
        custom: Object.fromEntries(own.map((f) => [f.code, o[f.code]]).filter(([, v]) => v)) as Record<string, string>,
      };
    }),
  };
}

/** Adds people from an Excel or CSV file (CRM-08). The file made by Export can be brought in again as it is. */
export function ImportContacts({ onClose, onAdded }: { onClose: () => void; onAdded: (message: string) => void }) {
  const fields = useCustomFields('contact');
  // A link to a record cannot be told apart by its name in a sheet.
  const custom = useMemo(() => (fields ?? []).filter((f) => f.type !== 'record'), [fields]);
  const [file, setFile] = useState<{ name: string; cells: string[][] } | null>(null);
  const [skip, setSkip] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Answer | null>(null);
  const { data: legal, error: legalError } = useDetailTemplates();
  const details = useMemo(() => detailSheetColumns(legal, 'contact', [...Object.values(NAMES).flat(), ...OURS]), [legal]);
  const planned = useMemo(() => (file ? plan(file.cells, custom, details) : null), [file, custom, details]);
  const ready = planned && 'rows' in planned ? planned : null;
  const problem = planned && 'problem' in planned ? planned : null;

  const template = () => {
    const example = custom.map((f) => (f.type === 'list' || f.type === 'multilist' ? f.options[0]?.label : EXAMPLE[f.type]) ?? '');
    downloadText(
      'contacts-template.csv',
      toCsv(
        ['First name', 'Last name', 'Company', 'Title', 'Department', 'Phone', 'Phone 2', 'Email', 'Email 2', 'Source', ...custom.map((f) => f.label)],
        [['Ravi', 'Gupta', 'Gupta Traders', 'Owner', 'Purchase', '98765 01234', '98765 05678', 'ravi@gupta.in', 'accounts@gupta.in', 'Trade fair', ...example]],
      ),
    );
  };

  const read = async (chosen: File) => {
    // Whatever goes wrong below, the file chosen before this one must not stay ready to import.
    setFile(null);
    setError('');
    try {
      setFile({ name: chosen.name, cells: await readSheet(chosen) });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'This file could not be read.');
    }
  };

  const add = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError('');
    try {
      const r = await api<Answer>('/contacts/import', { method: 'POST', body: { rows: ready.rows, skipDuplicates: skip } });
      setResult(r);
      onAdded(`${plural(r.created, 'contact')} imported${companiesText(r)}.`);
      if (!r.errors.length && !r.duplicates?.length) onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The file could not be imported. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const first = ready?.rows[0];
  const firstRow = first ? [first.name || [first.first_name, first.last_name].filter(Boolean).join(' '), first.company, first.title, first.department, first.phone, ...first.phones, first.email, ...first.emails, first.source, ...Object.values(first.custom)].filter(Boolean).join(' · ') : '';
  return (
    <Modal title="Import contacts" onClose={onClose} wide>
      {!result && (
        <>
          <p className="text-base text-ink-700">
            Use a sheet with a <span className="font-medium">Name</span> column (or First name and Last name), and any of Company, Title, Department, Phone, Phone 2, Email, Email 2, Source and your own fields. An Excel (.xlsx) or CSV file; the first sheet is read. Up to {formatNumber(LIMIT)} rows at a time.
          </p>
          <ul className="list-disc pl-5 text-sm text-ink-500">
            <li>A company goes by its name. One that is not here yet is added.</li>
            <li>For more phones or emails, use “Other phones” and “Other emails”, with a semicolon between them.</li>
            <li>{legalError ? 'The legal details could not load, so their columns are left out. Close this and open it again to bring them in.' : 'Legal details go in columns named like “Details: PAN”. “Kind of client” is the name of a detail template; left empty, the one that fits is used.'}</li>
            <li>Dates look like 31-12-2026, and amounts are in rupees. You become the owner of the people you add.</li>
          </ul>
          <div className="flex flex-wrap items-center gap-3">
            <Button size="sm" onClick={template}>
              Download template
            </Button>
            <input type="file" className="max-w-full text-base" accept=".csv,text/csv,.xlsx,.xls" aria-label="Choose an Excel or CSV file" disabled={busy} onClick={(e) => { e.currentTarget.value = ''; }} onChange={(e) => e.target.files?.[0] && void read(e.target.files[0])} />
          </div>
        </>
      )}
      {ready && !result && (
        <div className="flex flex-col gap-2 rounded-md border border-line bg-surface-subtle p-3 text-base">
          <p>
            <span className="font-medium">{file?.name}</span>: {plural(ready.rows.length, 'row')} ready.
          </p>
          <p className="break-words text-sm text-ink-500">First row: {firstRow || 'empty'}</p>
          {ready.unused.length > 0 && <p className="text-sm text-warning-strong">These columns are not used: {ready.unused.join(', ')}.</p>}
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={skip} onChange={(e) => setSkip(e.target.checked)} />
            Leave out people who are already here (the same name with the same phone, email or company)
          </label>
        </div>
      )}
      {problem && (
        <p role="alert" className={problem.limit ? 'rounded-md border border-warning-line bg-warning-faint p-3 text-base text-warning-strong' : 'text-sm text-danger-text'}>
          {problem.limit ? 'Limit reached. ' : ''}
          {problem.problem}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-danger-text">
          {error}
        </p>
      )}
      {result && <Result result={result} />}
      <div className="flex justify-end gap-2 border-t border-line pt-3">
        {result ? (
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        ) : (
          <>
            <Button onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button variant="primary" disabled={!ready || !fields || (!legal && !legalError) || busy} onClick={() => void add()}>
              {busy ? 'Importing…' : ready ? `Import ${plural(ready.rows.length, 'contact')}` : 'Import contacts'}
            </Button>
          </>
        )}
      </div>
    </Modal>
  );
}

const companiesText = (r: Answer) => (r.companies_created ? `, with ${r.companies_created === 1 ? '1 new company' : `${formatNumber(r.companies_created)} new companies`}` : '');

function Result({ result }: { result: Answer }) {
  const left = result.duplicates ?? [];
  return (
    <div role="status" className="flex flex-col gap-3 text-base">
      <p className="text-md font-semibold">
        {plural(result.created, 'contact')} imported{companiesText(result)}.
      </p>
      {left.length > 0 && (
        <p className="text-ink-700">
          {plural(left.length, 'row')} left out because the person is already here: {left.slice(0, 20).map((d) => `${d.name} (row ${d.row})`).join(', ')}
          {left.length > 20 ? ' and more' : ''}.
        </p>
      )}
      {result.errors.length > 0 && (
        <div className="flex flex-col gap-2">
          <p className="text-danger-text">
            {plural(result.errors.length, 'row')} could not be added. Correct {result.errors.length === 1 ? 'it' : 'them'} in the sheet and import it again: people who are already here are left out.
          </p>
          <ul className="max-h-64 overflow-y-auto rounded-md border border-line px-3 py-2 text-sm">
            {result.errors.slice(0, SHOWN).map((e) => (
              <li key={e.row} className="py-1">
                Row {e.row}: {e.message}
              </li>
            ))}
          </ul>
          {result.errors.length > SHOWN && <p className="text-sm text-ink-500">The first {SHOWN} are listed.</p>}
        </div>
      )}
    </div>
  );
}
