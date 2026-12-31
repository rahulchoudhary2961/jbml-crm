'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Button, Labeled, Modal, Skeleton, confirmAction, fieldClass } from '@/components/ui';
import { api } from '@/lib/api';
import { useAccess } from '@/lib/access';
import { useDetailTemplates, type DetailTemplate, type DetailTemplates } from '@/lib/detail-templates';
import { useOnce } from '@/lib/use-once';
import { ErrorState, StateBox } from '../../tasks/task-ui';

/** Settings → Detail templates (CRM-08): which legal details each kind of client is asked for. */
export function DetailTemplatesView() {
  const access = useAccess();
  const canChange = !access || access.rights.crm_settings === true;
  const { data, error, load } = useDetailTemplates();
  const [editing, setEditing] = useState<DetailTemplate | 'new' | null>(null);
  const [search, setSearch] = useState('');
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const remove = async (t: DetailTemplate) => {
    if (!(await confirmAction(`Delete the template “${t.name}”?`))) return;
    try {
      await api(`/detail-templates/${t.id}`, { method: 'DELETE' });
      setNotice({ ok: true, text: `“${t.name}” deleted.` });
      load();
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : 'Could not delete' });
    }
  };
  const full = !!data && data.templates.length >= data.max;
  const q = search.trim().toLowerCase();
  const shown = (data?.templates ?? []).filter((t) => !q || t.name.toLowerCase().includes(q) || t.fields.some((f) => f.label.toLowerCase().includes(q)));
  const add = <Button variant="primary" disabled={full} onClick={() => setEditing('new')}>Add template</Button>;
  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href="/settings" className="text-sm text-primary hover:underline">← Settings</Link>
          <h1 className="text-3xl font-semibold">Detail templates</h1>
          <p className="text-base text-ink-500">Which legal details each kind of client is asked for, like a PAN, a Udyam number or a CIN. Document templates can print them with the field “Client details”.</p>
        </div>
        {canChange && data && add}
      </div>
      {!canChange && <p className="rounded-lg border border-line bg-surface-subtle p-3 text-sm text-ink-700">You can see the templates. Only people with the “CRM settings” right can change them.</p>}
      {full && <p className="text-sm text-ink-500">You have {data.max} templates, the most a company can have.</p>}
      {notice && <p role={notice.ok ? 'status' : 'alert'} className={notice.ok ? 'text-sm text-ink-700' : 'text-sm text-danger-text'}>{notice.text}</p>}
      {error ? (
        <ErrorState error={error} onRetry={load} what="detail templates" />
      ) : !data ? (
        <div className="flex flex-col gap-2" aria-busy="true">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      ) : data.templates.length === 0 ? (
        <StateBox title="No detail templates yet" action={canChange && add}>Add one for each kind of client you deal with, such as an individual or a company.</StateBox>
      ) : (
        <>
          <input type="search" aria-label="Search templates" placeholder="Search templates and fields" className={`${fieldClass} max-w-sm`} value={search} onChange={(e) => setSearch(e.target.value)} />
          {shown.length === 0 ? (
            <StateBox title="Nothing matches" action={<Button onClick={() => setSearch('')}>Clear the search</Button>}>Try a different name.</StateBox>
          ) : (
            <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
              {shown.map((t) => (
                <li key={t.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2 text-md font-semibold">
                      {t.name}
                      {t.contact_default && <Tag>New contacts</Tag>}
                      {t.company_default && <Tag>New companies</Tag>}
                      {!t.is_active && <Tag>Off</Tag>}
                    </p>
                    <p className="text-sm text-ink-500">{t.fields.map((f) => f.label).join(', ')}</p>
                  </div>
                  {canChange && (
                    <div className="flex gap-2">
                      <Button size="sm" onClick={() => setEditing(t)}>Edit</Button>
                      <Button size="sm" onClick={() => void remove(t)}>Delete</Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {editing && data && (
        <TemplateDialog
          template={editing === 'new' ? undefined : editing}
          data={data}
          onClose={() => setEditing(null)}
          onSaved={(name) => {
            setEditing(null);
            setNotice({ ok: true, text: `“${name}” saved.` });
            load();
          }}
        />
      )}
    </div>
  );
}

const Tag = ({ children }: { children: React.ReactNode }) => <span className="rounded-sm bg-surface-subtle px-1 text-xs font-medium text-ink-700">{children}</span>;

type Field = { key: number; code?: string; label: string };

function TemplateDialog({ template, data, onClose, onSaved }: { template?: DetailTemplate; data: DetailTemplates; onClose: () => void; onSaved: (name: string) => void }) {
  const [name, setName] = useState(template?.name ?? '');
  const [fields, setFields] = useState<Field[]>(() => (template?.fields ?? []).map((f, i) => ({ ...f, key: i })));
  const [next, setNext] = useState(1000);
  const [active, setActive] = useState(template?.is_active ?? true);
  const [sort, setSort] = useState(template?.sort ?? 500);
  const [forContact, setForContact] = useState(template?.contact_default ?? false);
  const [forCompany, setForCompany] = useState(template?.company_default ?? false);
  const [problem, setProblem] = useState('');
  const [busy, once] = useOnce();
  const free = data.known.filter((k) => !fields.some((f) => f.code === k.code));
  const add = (f: { code?: string; label: string }) => {
    setFields((x) => [...x, { ...f, key: next }]);
    setNext((n) => n + 1);
  };
  const move = (i: number, by: number) =>
    setFields((x) => {
      const y = [...x];
      [y[i], y[i + by]] = [y[i + by], y[i]];
      return y;
    });
  const save = () =>
    once(async () => {
      setProblem('');
      const body = { name, fields: fields.map(({ code, label }) => ({ code, label })), is_active: active, sort, contact_default: active && forContact, company_default: active && forCompany };
      try {
        await api(template ? `/detail-templates/${template.id}` : '/detail-templates', { method: template ? 'PUT' : 'POST', body });
        onSaved(name.trim());
      } catch (err) {
        setProblem(err instanceof Error ? err.message : 'Could not save');
      }
    });
  return (
    <Modal title={template ? 'Edit detail template' : 'New detail template'} onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <Labeled label="Name">
          <input autoFocus required maxLength={60} className={fieldClass} value={name} onChange={(e) => setName(e.target.value)} placeholder="Trust or society" />
        </Labeled>
        <div className="flex flex-col gap-2">
          <p className="text-sm font-medium text-ink-700">Fields, in the order the form shows them</p>
          {fields.length === 0 && <p className="text-sm text-ink-500">None yet. Add the first one below.</p>}
          {fields.map((f, i) => (
            <div key={f.key} className="flex items-center gap-2">
              <input aria-label={`Name of field ${i + 1}`} required maxLength={60} className={`${fieldClass} min-w-0 flex-1`} value={f.label} onChange={(e) => setFields((x) => x.map((y) => (y.key === f.key ? { ...y, label: e.target.value } : y)))} />
              <Button size="sm" type="button" disabled={i === 0} aria-label={`Move ${f.label} up`} onClick={() => move(i, -1)}>↑</Button>
              <Button size="sm" type="button" disabled={i === fields.length - 1} aria-label={`Move ${f.label} down`} onClick={() => move(i, 1)}>↓</Button>
              <Button size="sm" type="button" aria-label={`Remove ${f.label}`} onClick={() => setFields((x) => x.filter((y) => y.key !== f.key))}>×</Button>
            </div>
          ))}
          {fields.length < data.max_fields ? (
            <select aria-label="Add a field" className={fieldClass} value="" onChange={(e) => { const k = data.known.find((x) => x.code === e.target.value); add(k ?? { label: '' }); }}>
              <option value="">Add a field…</option>
              {free.map((k) => <option key={k.code} value={k.code}>{k.label}</option>)}
              <option value="own">A field of my own</option>
            </select>
          ) : (
            <p className="text-sm text-ink-500">That is {data.max_fields} fields, the most a template can have.</p>
          )}
          <p className="text-sm text-ink-500">A company has its own GSTIN and PAN, so those two are asked of contacts only. Removing a field hides what clients have in it, and it is cleared the next time a client is saved.</p>
        </div>
        <label className="flex items-center gap-2 text-base"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />Active: it can be chosen for a client</label>
        <label className="flex items-center gap-2 text-base"><input type="checkbox" disabled={!active} checked={active && forContact} onChange={(e) => setForContact(e.target.checked)} />New contacts start with it</label>
        <label className="flex items-center gap-2 text-base"><input type="checkbox" disabled={!active} checked={active && forCompany} onChange={(e) => setForCompany(e.target.checked)} />New companies start with it</label>
        <Labeled label="Sort order (lower comes first)">
          <input type="number" min={0} max={100000} className={fieldClass} value={sort} onChange={(e) => setSort(Math.trunc(Number(e.target.value)))} />
        </Labeled>
        {problem && <p role="alert" className="text-sm text-danger-text">{problem}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={busy || !fields.length}>Save</Button>
        </div>
      </form>
    </Modal>
  );
}
