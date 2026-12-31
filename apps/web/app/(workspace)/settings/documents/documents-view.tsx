'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Labeled, Modal, Skeleton, fieldClass } from '@/components/ui';
import { api } from '@/lib/api';
import { apiUpload, type DocField, type DocRecordType } from '@/lib/documents';
import { useOnce } from '@/lib/use-once';
import { ErrorState, StateBox } from '../../tasks/task-ui';

interface Template {
  id: string;
  name: string;
  record_type: DocRecordType;
  format: 'text' | 'docx';
  body: string;
  has_docx: boolean;
  print_company: boolean;
  print_logo: boolean;
  bank_mode: 'none' | 'default' | 'all' | 'chosen';
  bank_account_ids: string[];
  print_stamp: boolean;
  print_signature: boolean;
  print_qr: boolean;
  author_name: string | null;
  is_active: boolean;
  sort: number;
  pipeline_ids: string[];
  item_kind?: 'all' | 'goods' | 'service';
  user_ids?: string[];
  department_ids?: string[];
}
interface Builtin {
  key: string;
  name: string;
  record_type: DocRecordType;
  body: string;
  bank_mode: Template['bank_mode'];
  print_company: boolean;
  print_logo: boolean;
  print_stamp: boolean;
  print_signature: boolean;
  print_qr: boolean;
}
interface Reply {
  templates: Template[];
  builtins: Builtin[];
  max_templates: number;
}
interface Account {
  id: string;
  label: string;
  bank_name: string | null;
  is_default: boolean;
  /** Which of our further companies has it; null is the main one. */
  company_name?: string | null;
}

const KIND: Record<DocRecordType, string> = { deal: 'Deals', quote: 'Quotes', invoice: 'Invoices' };
const BANK: Record<Template['bank_mode'], string> = { none: 'No bank details', default: 'The default account', all: 'All accounts', chosen: 'Accounts I choose' };

/**
 * Document templates (CRM-40), like Bitrix24's document templates: the built-in ones, and your own, either text with merge fields or an
 * uploaded Word file. Each says which company details and bank accounts to print, and whether the stamp, signature and UPI QR code print.
 */
export function DocumentTemplatesView() {
  const [data, setData] = useState<Reply | null>(null);
  const [fields, setFields] = useState<DocField[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [editing, setEditing] = useState<Partial<Template> | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, once] = useOnce();

  const load = useCallback(() => {
    api<Reply>('/documents/admin/templates')
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch(setError);
  }, []);
  useEffect(() => {
    // Loading the templates when the page opens is what this effect is for.
    load();
    api<{ fields: DocField[] }>('/documents/templates').then((d) => setFields(d.fields)).catch(() => {});
  }, [load]);

  const remove = (t: Template) =>
    once(async () => {
      setProblem('');
      try {
        await api(`/documents/admin/templates/${t.id}`, { method: 'DELETE' });
        setConfirmId(null);
        setNotice(`Deleted “${t.name}”.`);
        load();
      } catch (err) {
        setProblem(err instanceof Error ? err.message : 'Could not delete');
      }
    });

  const full = (data?.templates.length ?? 0) >= (data?.max_templates ?? 100);

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div>
        <Link href="/settings" className="text-sm text-primary hover:underline">← Settings</Link>
        <h1 className="text-3xl font-semibold">Document templates</h1>
        <p className="text-base text-ink-500">
          Make a quote, invoice or proposal as a PDF or Word file from a deal, quote or invoice. The built-in templates always work. Make your own to change the wording, or upload a Word file with merge fields like {'{{client_name}}'}.
        </p>
      </div>
      {error ? (
        <ErrorState error={error} what="document templates" onRetry={load} />
      ) : !data ? (
        <div role="status" aria-label="Loading templates" className="flex flex-col gap-2">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      ) : (
        <>
          <div className="flex justify-end">
            <Button variant="primary" disabled={full} onClick={() => setEditing({ record_type: 'invoice', format: 'text', bank_mode: 'default', print_company: true, print_logo: true, print_stamp: true, print_signature: true, print_qr: false, body: '' })}>
              Add template
            </Button>
          </div>
          {notice && <p role="status" className="text-sm text-success-strong">{notice}</p>}
          {problem && <p role="alert" className="text-sm text-danger-text">{problem}</p>}
          {full && <StateBox title="Limit reached">You have {data.max_templates} templates. Delete some to add more.</StateBox>}

          <h2 className="text-lg font-semibold">Your templates</h2>
          {data.templates.length === 0 ? (
            <StateBox title="No templates of your own yet" action={<Button variant="primary" onClick={() => setEditing({ record_type: 'invoice', format: 'text', bank_mode: 'default', print_company: true, print_logo: true, print_stamp: true, print_signature: true, print_qr: false, body: '' })}>Add a template</Button>}>
              Start from a built-in template below with “Make a copy”, or upload your own Word file.
            </StateBox>
          ) : (
            <ul className="flex flex-col gap-2">
              {data.templates.map((t) => (
                <li key={t.id} className="flex flex-col gap-1 rounded-lg border border-line bg-surface p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-md font-semibold">{t.name}</span>
                    <span className="rounded-sm bg-surface-subtle px-1 text-xs text-ink-700">{KIND[t.record_type]}</span>
                    <span className="rounded-sm bg-surface-subtle px-1 text-xs text-ink-700">{t.format === 'docx' ? 'Word file' : 'Text'}</span>
                    {!t.is_active && <span className="rounded-sm bg-surface-muted px-1 text-xs text-ink-700">Off</span>}
                    {t.item_kind && t.item_kind !== 'all' && <span className="rounded-sm bg-surface-subtle px-1 text-xs text-ink-700">{t.item_kind === 'goods' ? 'Goods only' : 'Services only'}</span>}
                    {t.pipeline_ids.length > 0 && <span className="rounded-sm bg-surface-subtle px-1 text-xs text-ink-700">{t.pipeline_ids.length} {t.pipeline_ids.length === 1 ? 'pipeline' : 'pipelines'}</span>}
                    {t.format === 'docx' && !t.has_docx && <span className="rounded-sm bg-warning-faint px-1 text-xs text-warning-strong">No file yet</span>}
                  </div>
                  <p className="text-sm text-ink-500">
                    {BANK[t.bank_mode]}
                    {t.print_stamp ? ' · stamp' : ''}
                    {t.print_signature ? ' · signature' : ''}
                    {t.print_qr ? ' · UPI QR code' : ''}
                  </p>
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <Button size="sm" onClick={() => setEditing(t)}>Edit</Button>
                    {confirmId === t.id ? (
                      <span className="flex items-center gap-1 text-sm">
                        Delete this template?
                        <Button size="sm" variant="danger" disabled={busy} onClick={() => void remove(t)}>Yes, delete</Button>
                        <Button size="sm" onClick={() => setConfirmId(null)}>Keep</Button>
                      </span>
                    ) : (
                      <Button size="sm" onClick={() => setConfirmId(t.id)}>Delete</Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}

          <h2 className="text-lg font-semibold">Built-in templates</h2>
          <ul className="flex flex-col gap-2">
            {data.builtins.map((b) => (
              <li key={b.key} className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface p-3">
                <span className="text-md font-semibold">{b.name}</span>
                <span className="rounded-sm bg-surface-subtle px-1 text-xs text-ink-700">{KIND[b.record_type]}</span>
                <span className="text-sm text-ink-500">{BANK[b.bank_mode]}{b.print_qr ? ' · UPI QR code' : ''}</span>
                <Button
                  size="sm"
                  className="ml-auto"
                  disabled={full}
                  onClick={() => setEditing({ name: `${b.name} (copy)`, record_type: b.record_type, format: 'text', body: b.body, bank_mode: b.bank_mode, print_company: b.print_company, print_logo: b.print_logo, print_stamp: b.print_stamp, print_signature: b.print_signature, print_qr: b.print_qr })}
                >
                  Make a copy
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
      {editing && (
        <TemplateDialog
          initial={editing}
          fields={fields}
          onClose={() => setEditing(null)}
          onSaved={(msg) => {
            setEditing(null);
            setNotice(msg);
            load();
          }}
        />
      )}
    </div>
  );
}

function TemplateDialog({ initial, fields, onClose, onSaved }: { initial: Partial<Template>; fields: DocField[]; onClose: () => void; onSaved: (msg: string) => void }) {
  const isNew = !initial.id;
  const [f, setF] = useState({ ...initial, bank_account_ids: initial.bank_account_ids ?? [] } as Partial<Template>);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [pipelines, setPipelines] = useState<{ id: string; name: string }[]>([]);
  const [people, setPeople] = useState<{ id: string; name: string }[]>([]);
  const [departments, setDepartments] = useState<{ id: string; name: string }[]>([]);
  const [problem, setProblem] = useState('');
  const [busy, once] = useOnce();
  const area = useRef<HTMLTextAreaElement>(null);
  const set = <K extends keyof Template>(k: K, v: Template[K]) => setF((x) => ({ ...x, [k]: v }));

  useEffect(() => {
    api<{ accounts: Account[] }>('/documents/admin/bank-accounts').then((d) => setAccounts(d.accounts)).catch(() => {});
    api<{ id: string; name: string }[]>('/deals/pipelines').then(setPipelines).catch(() => {});
    api<{ people: { id: string; name: string; status?: string }[] }>('/people').then((d) => setPeople(d.people.filter((p) => p.status !== 'deactivated'))).catch(() => {});
    api<{ departments: { id: string; name: string }[] }>('/departments').then((d) => setDepartments(d.departments)).catch(() => {});
  }, []);

  const insert = (key: string) => {
    const el = area.current;
    const at = el?.selectionStart ?? (f.body ?? '').length;
    const body = f.body ?? '';
    set('body', `${body.slice(0, at)}{{${key}}}${body.slice(at)}`);
  };

  const save = () =>
    once(async () => {
      setProblem('');
      try {
        let id = initial.id;
        const body = { ...f, item_kind: f.record_type === 'invoice' ? 'all' : (f.item_kind ?? 'all'), bank_account_ids: f.bank_mode === 'chosen' ? f.bank_account_ids : [] };
        if (id) await api(`/documents/admin/templates/${id}`, { method: 'PUT', body });
        else id = (await api<{ id: string }>('/documents/admin/templates', { method: 'POST', body })).id;
        if (f.format === 'docx' && file) await apiUpload(`/documents/admin/templates/${id}/docx`, file, 'POST');
        onSaved(`Saved “${f.name}”.`);
      } catch (err) {
        setProblem(err instanceof Error ? err.message : 'Could not save');
      }
    });

  const check = (k: 'print_company' | 'print_logo' | 'print_stamp' | 'print_signature' | 'print_qr', label: string) => (
    <label className="flex items-center gap-2 text-base">
      <input type="checkbox" checked={!!f[k]} onChange={(e) => set(k, e.target.checked)} />
      {label}
    </label>
  );

  return (
    <Modal title={isNew ? 'Add document template' : 'Edit document template'} onClose={onClose} wide>
      <Labeled label="Name">
        <input className={fieldClass} value={f.name ?? ''} maxLength={100} onChange={(e) => set('name', e.target.value)} />
      </Labeled>
      <div className="grid grid-cols-2 gap-3">
        <Labeled label="For">
          <select className={fieldClass} value={f.record_type} disabled={!isNew} onChange={(e) => set('record_type', e.target.value as DocRecordType)}>
            {(Object.keys(KIND) as DocRecordType[]).map((k) => <option key={k} value={k}>{KIND[k]}</option>)}
          </select>
        </Labeled>
        <Labeled label="Written as">
          <select className={fieldClass} value={f.format} disabled={!isNew} onChange={(e) => set('format', e.target.value as Template['format'])}>
            <option value="text">Text with merge fields</option>
            <option value="docx">Word file (DOCX)</option>
          </select>
        </Labeled>
      </div>
      {f.format === 'text' ? (
        <>
          <Labeled label="Text">
            <textarea ref={area} aria-label="Template text" className="min-h-48 rounded-md border border-line bg-surface px-3 py-2 font-mono text-sm" value={f.body ?? ''} onChange={(e) => set('body', e.target.value)} />
          </Labeled>
          <label className="flex items-center gap-2 text-sm text-ink-700">
            Add a merge field
            <select className="h-8 rounded-md border border-line bg-surface px-2 text-sm" value="" aria-label="Add a merge field" onChange={(e) => e.target.value && insert(e.target.value)}>
              <option value="">Choose…</option>
              {fields.map((x) => <option key={x.key} value={x.key}>{x.group}: {x.label}</option>)}
            </select>
          </label>
          <p className="text-xs text-ink-500">A line starting with # is a heading. A line that is only a block, like {'{{items_table}}'}, draws the table of lines, the GST split, the bank details, the QR code or the stamp. A line whose merge fields are all empty is left out.</p>
        </>
      ) : (
        <Labeled label={initial.has_docx ? 'Replace the Word file' : 'Word file'}>
          <input type="file" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" aria-label="Word file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          <span className="text-xs text-ink-500">Up to 5 MB. Write merge fields in the file like {'{{client_name}}'}, {'{{company_gstin}}'}, {'{{total}}'} or {'{{items}}'}. Word may split a field over several runs; that works.</span>
        </Labeled>
      )}
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex items-center gap-2 text-base">
          <input type="checkbox" checked={f.is_active ?? true} onChange={(e) => set('is_active', e.target.checked)} />
          Active: it can be used to make documents
        </label>
        <Labeled label="Sort order (lower comes first)">
          <input type="number" min={0} max={100000} className={fieldClass} value={f.sort ?? 500} onChange={(e) => set('sort', Math.trunc(Number(e.target.value)))} />
        </Labeled>
      </div>
      <details className="rounded-md border border-line p-3" open={!!(f.user_ids?.length || f.department_ids?.length)}>
        <summary className="cursor-pointer text-sm font-medium text-ink-700">Who can use it (nothing ticked means everyone)</summary>
        <div className="mt-2 grid grid-cols-1 gap-3 md:grid-cols-2">
          {([['department_ids', 'Departments', departments], ['user_ids', 'People', people]] as const).map(([key, label, list]) => (
            <fieldset key={key} className="flex max-h-40 flex-col gap-1 overflow-y-auto">
              <legend className="text-sm font-medium text-ink-700">{label}</legend>
              {list.length === 0 && <p className="text-sm text-ink-500">None yet.</p>}
              {list.map((x) => (
                <label key={x.id} className="flex items-center gap-2 text-base">
                  <input type="checkbox" checked={(f[key] ?? []).includes(x.id)} onChange={(e) => set(key, e.target.checked ? [...(f[key] ?? []), x.id] : (f[key] ?? []).filter((v) => v !== x.id))} />
                  {x.name}
                </label>
              ))}
            </fieldset>
          ))}
        </div>
        <p className="mt-2 text-sm text-ink-500">A department includes the departments under it. The owner and admins can always use every template.</p>
      </details>
      {f.record_type !== 'invoice' && (
        <Labeled label="Lines it prints">
          <select className={fieldClass} value={f.item_kind ?? 'all'} onChange={(e) => set('item_kind', e.target.value as 'all' | 'goods' | 'service')}>
            <option value="all">Goods and services</option>
            <option value="goods">Goods only, and their total</option>
            <option value="service">Services only, and their total</option>
          </select>
        </Labeled>
      )}
      {f.record_type === 'deal' && pipelines.length > 1 && (
        <fieldset className="flex flex-col gap-2 rounded-md border border-line p-3">
          <legend className="px-1 text-sm font-medium text-ink-700">Pipelines (none ticked means every pipeline)</legend>
          {pipelines.map((p) => (
            <label key={p.id} className="flex items-center gap-2 text-base">
              <input type="checkbox" checked={(f.pipeline_ids ?? []).includes(p.id)} onChange={(e) => set('pipeline_ids', e.target.checked ? [...(f.pipeline_ids ?? []), p.id] : (f.pipeline_ids ?? []).filter((x) => x !== p.id))} />
              {p.name}
            </label>
          ))}
        </fieldset>
      )}
      <fieldset className="flex flex-col gap-2 rounded-md border border-line p-3">
        <legend className="px-1 text-sm font-medium text-ink-700">What it prints</legend>
        {check('print_company', 'Company details (name, address, GSTIN, PAN, phone)')}
        {check('print_logo', 'Logo')}
        {check('print_stamp', 'Stamp')}
        {check('print_signature', 'Signature')}
        {f.record_type === 'invoice' && check('print_qr', 'UPI QR code for the amount due')}
        <Labeled label="Bank accounts">
          <select className={fieldClass} value={f.bank_mode} onChange={(e) => set('bank_mode', e.target.value as Template['bank_mode'])}>
            {(Object.keys(BANK) as Template['bank_mode'][]).map((k) => <option key={k} value={k}>{BANK[k]}</option>)}
          </select>
        </Labeled>
        {f.bank_mode === 'chosen' &&
          (accounts.length === 0 ? (
            <p className="text-sm text-ink-500">Add bank accounts in Settings → Company profile first.</p>
          ) : (
            accounts.map((a) => (
              <label key={a.id} className="flex items-center gap-2 text-base">
                <input type="checkbox" checked={(f.bank_account_ids ?? []).includes(a.id)} onChange={(e) => set('bank_account_ids', e.target.checked ? [...(f.bank_account_ids ?? []), a.id] : (f.bank_account_ids ?? []).filter((x) => x !== a.id))} />
                {a.company_name ? `${a.company_name} · ` : ''}{a.label}{a.bank_name ? ` · ${a.bank_name}` : ''}
              </label>
            ))
          ))}
      </fieldset>
      {problem && <p role="alert" className="text-sm text-danger-text">{problem}</p>}
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={busy || !(f.name ?? '').trim()} onClick={() => void save()}>Save template</Button>
      </div>
    </Modal>
  );
}
