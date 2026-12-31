'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Button, Labeled, Modal, Skeleton, fieldClass, confirmAction } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useOnce } from '@/lib/use-once';
import { formatDate } from '@/lib/tasks';
import { TARGET_LABEL, embedLink, iframeSnippet, scriptSnippet, type FormTarget, type Meta, type WebForm } from '@/lib/web-forms';
import { ErrorState, StateBox } from '../../tasks/task-ui';
import { FormEditor } from './form-editor';

const TREND = { up: 'More than the 14 days before', down: 'Fewer than the 14 days before', same: 'Same as the 14 days before', collecting: 'Still collecting data' };

/** Settings → Web forms (CRM-01): every form of the company, with its link and embed code, and the builder. */
export function FormsView() {
  const [forms, setForms] = useState<WebForm[] | null>(null);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [company, setCompany] = useState('Your company');
  const [error, setError] = useState<unknown>(null);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<WebForm | null>(null);
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState('');
  const [embed, setEmbed] = useState<WebForm | null>(null);
  const [busy, once] = useOnce();
  const [picked, setPicked] = useState<string[]>([]);
  const origin = typeof window === 'undefined' ? '' : window.location.origin;

  const load = useCallback(async () => {
    try {
      const [l, m] = await Promise.all([api<{ forms: WebForm[] }>('/web-forms'), api<Meta>('/web-forms/meta')]);
      setForms(l.forms);
      setMeta(m);
      setError(null);
      api<{ company: { name: string } }>('/me').then((me) => setCompany(me.company.name)).catch(() => undefined);
    } catch (err) {
      setError(err);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const bulk = (action: 'open' | 'close' | 'delete') => act(async () => { await api('/web-forms/bulk', { method: 'POST', body: { ids: picked, action } }); setPicked([]); });
  const act = (fn: () => Promise<unknown>) =>
    once(async () => {
      setNotice('');
      try {
        await fn();
        await load();
      } catch (err) {
        setNotice(err instanceof Error ? err.message : 'Something went wrong');
      }
    });
  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setNotice(`${what} copied.`);
    } catch {
      setNotice('Could not copy. Select the text and copy it yourself.');
    }
  };

  if (editing && meta) {
    return <FormEditor initial={editing} meta={meta} company={company} onClose={() => { setEditing(null); void load(); }} onSaved={(f) => setForms((x) => x?.map((y) => (y.id === f.id ? f : y)) ?? x)} />;
  }

  const shown = (forms ?? []).filter((f) => f.name.toLowerCase().includes(search.trim().toLowerCase()));
  const atLimit = !!meta && !!forms && forms.length >= meta.max_forms;

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href="/settings" className="text-sm text-primary hover:underline">← Settings</Link>
          <h1 className="text-3xl font-semibold">Web forms</h1>
          <p className="text-base text-ink-500">Put a form on your website. What people send becomes a lead, a deal, a quote, a contact or an item of your own record types.</p>
        </div>
        <Button variant="primary" onClick={() => setCreating(true)} disabled={!forms || atLimit}>New form</Button>
      </div>
      {notice && <p role="status" className="rounded-md border border-line bg-surface-subtle px-3 py-2 text-sm">{notice}</p>}
      {atLimit && <p role="status" className="rounded-md border border-warning-line bg-warning-faint px-3 py-2 text-sm text-warning-strong">Limit reached: you have {forms!.length} forms, the most a company can have. Delete one you no longer use to add another.</p>}

      {error ? (
        <ErrorState error={error} onRetry={() => void load()} what="web forms" />
      ) : forms === null ? (
        <div role="status" aria-label="Loading" className="flex flex-col gap-2"><Skeleton className="h-20" /><Skeleton className="h-20" /><Skeleton className="h-20" /></div>
      ) : forms.length === 0 ? (
        <StateBox title="No forms yet" action={<Button variant="primary" onClick={() => setCreating(true)}>Make your first form</Button>}>
          A form on your website or a landing page sends every enquiry straight into the CRM, with who sent it, where they came from and what they agreed to.
        </StateBox>
      ) : (
        <>
          <input className={`${fieldClass} max-w-sm`} type="search" placeholder="Search forms" aria-label="Search forms" value={search} onChange={(e) => setSearch(e.target.value)} />
          {picked.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-line bg-surface-subtle px-3 py-2 text-sm">
              <span className="font-medium">{picked.length} selected</span>
              <Button size="sm" disabled={busy} onClick={() => void bulk('open')}>Open</Button>
              <Button size="sm" disabled={busy} onClick={() => void bulk('close')}>Close</Button>
              <Button size="sm" variant="danger" disabled={busy} onClick={async () => (await confirmAction(`Delete ${picked.length} ${picked.length === 1 ? 'form' : 'forms'}? Their links stop working. Records they made stay.`)) && void bulk('delete')}>Delete</Button>
              <Button size="sm" onClick={() => setPicked([])}>Clear</Button>
            </div>
          )}
          {shown.length === 0 ? (
            <StateBox title="No forms match">Nothing is called “{search}”. Clear the search to see all {forms.length}.</StateBox>
          ) : (
            <ul className="flex flex-col gap-3">
              {shown.map((f) => (
                <li key={f.id} className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <input type="checkbox" aria-label={`Select ${f.name}`} checked={picked.includes(f.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, f.id] : picked.filter((x) => x !== f.id))} />
                    <div className="min-w-0 flex-1">
                      <p className="text-md font-semibold">{f.name} {!f.is_active && <span className="ml-1 rounded-full bg-surface-muted px-2 py-0.5 text-xs font-medium text-ink-600">Closed</span>}</p>
                      <p className="text-sm text-ink-500">{f.target === 'item' ? `An item of ${meta?.record_types.find((t) => t.id === f.record_type_id)?.name ?? 'a deleted record type (closed to visitors)'}` : TARGET_LABEL[f.target]} · {f.submissions} {f.submissions === 1 ? 'submission' : 'submissions'}{f.legacy ? ' · classic form' : ''}</p>
                      <p className="text-sm text-ink-500">
                        Last 14 days: {f.views_14 ?? 0} {f.views_14 === 1 ? 'view' : 'views'}, {f.sent_14 ?? 0} sent{f.conversion === null || f.conversion === undefined ? '' : ` (${f.conversion}% conversion)`} · {TREND[f.trend ?? 'collecting']}
                        {f.active_changed_at ? ` · ${f.is_active ? 'Opened' : 'Closed'} by ${f.active_changed_by_name ?? 'someone who has left'} on ${formatDate(f.active_changed_at)}` : ''} · Made on {formatDate(f.created_at)}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" onClick={() => setEditing(f)}>Edit</Button>
                      <Button size="sm" onClick={() => void act(() => api(`/web-forms/${f.id}`, { method: 'PUT', body: { is_active: !f.is_active } }))} disabled={busy}>{f.is_active ? 'Close' : 'Open'}</Button>
                      <Button size="sm" onClick={() => void act(() => api(`/web-forms/${f.id}/duplicate`, { method: 'POST' }))} disabled={busy || atLimit}>Duplicate</Button>
                      <Button size="sm" onClick={async () => (await confirmAction(`Start the counts of “${f.name}” again? What people sent, and the records it made, stay.`)) && void act(() => api(`/web-forms/${f.id}/reset-counters`, { method: 'POST' }))} disabled={busy}>Reset counters</Button>
                      <Button size="sm" variant="danger" onClick={async () => (await confirmAction(`Delete the form “${f.name}”? Its link stops working. Records it made stay.`)) && void act(() => api(`/web-forms/${f.id}`, { method: 'DELETE' }))} disabled={busy}>Delete</Button>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <a className="break-all text-primary hover:underline" href={`/f/${f.key}`} target="_blank" rel="noreferrer">{origin}/f/{f.key}</a>
                    <Button size="sm" onClick={() => void copy(embedLink(origin, f.key), 'Link')}>Copy link</Button>
                    <Button size="sm" onClick={() => setEmbed(f)}>Embed code</Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {creating && meta && <NewForm meta={meta} onClose={() => setCreating(false)} onCreated={(f) => { setCreating(false); setEditing(f); }} />}
      {embed && (
        <Modal title={`Embed “${embed.name}”`} onClose={() => setEmbed(null)} wide>
          <p className="text-sm text-ink-500">Paste one of these on your page.</p>
          {[['Iframe', iframeSnippet(origin, embed.key)], ['Script', scriptSnippet(origin, embed.key)]].map(([t, code]) => (
            <div key={t} className="flex flex-col gap-1">
              <p className="text-sm font-medium">{t}</p>
              <textarea readOnly rows={3} className={`${fieldClass} py-2 font-mono text-sm`} value={code} aria-label={`${t} code`} />
              <Button size="sm" className="self-start" onClick={() => void copy(code, `${t} code`)}>Copy {t.toLowerCase()} code</Button>
            </div>
          ))}
        </Modal>
      )}
    </div>
  );
}

function NewForm({ meta, onClose, onCreated }: { meta: Meta; onClose: () => void; onCreated: (f: WebForm) => void }) {
  const [name, setName] = useState('');
  const [target, setTarget] = useState<FormTarget>(meta.targets[0]);
  const [template, setTemplate] = useState('');
  const [typeId, setTypeId] = useState(meta.record_types[0]?.id ?? '');
  const choose = (id: string, title: string) => {
    // A name nobody typed follows the ready-made form.
    if (!name.trim() || meta.templates.some((t) => t.name === name)) setName(id ? title : '');
    setTemplate(id);
  };
  const [error, setError] = useState('');
  const [busy, once] = useOnce();
  return (
    <Modal title="New web form" onClose={onClose} wide>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void once(async () => {
        try { onCreated(await api<WebForm>('/web-forms', { method: 'POST', body: template ? { name, template } : { name, target, ...(target === 'item' ? { record_type_id: typeId } : {}) } })); } catch (err) { setError(err instanceof ApiError || err instanceof Error ? err.message : 'Could not create'); }
      }); }}>
        <fieldset>
          <legend className="mb-1 text-sm font-medium text-ink-700">Start from</legend>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {[{ id: '', name: 'Your own form', about: 'You choose what it creates and which fields it asks.' }, ...meta.templates].map((t) => (
              <label key={t.id} className={`flex cursor-pointer items-start gap-2 rounded-md border p-3 ${template === t.id ? 'border-primary bg-surface-subtle' : 'border-line'}`}>
                <input type="radio" name="template" className="mt-1" checked={template === t.id} onChange={() => choose(t.id, t.name)} />
                <span><span className="block text-base font-medium">{t.name}</span><span className="block text-sm text-ink-500">{t.about}</span></span>
              </label>
            ))}
          </div>
        </fieldset>
        <Labeled label="Form name"><input className={fieldClass} value={name} onChange={(e) => setName(e.target.value)} placeholder="Website enquiry" maxLength={120} autoFocus /></Labeled>
        {!template && <Labeled label="What it creates">
          <select className={fieldClass} value={target} onChange={(e) => setTarget(e.target.value as FormTarget)}>{meta.targets.map((t) => <option key={t} value={t}>{TARGET_LABEL[t]}</option>)}</select>
        </Labeled>}
        {!template && target === 'item' && (
          <Labeled label="Record type">
            <select className={fieldClass} value={typeId} onChange={(e) => setTypeId(e.target.value)}>{meta.record_types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
          </Labeled>
        )}
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        <Button type="submit" variant="primary" loading={busy} disabled={!name.trim()}>Create and edit</Button>
      </form>
    </Modal>
  );
}
