'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Labeled, Modal, Skeleton, fieldClass } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api } from '@/lib/api';
import { useOnce } from '@/lib/use-once';
import { ErrorState, StateBox } from '../../tasks/task-ui';

export type TemplateType = 'any' | 'lead' | 'deal' | 'contact' | 'company' | 'quote' | 'invoice';
export type RecordKind = Exclude<TemplateType, 'any'>;

export interface EmailTemplate {
  id: string;
  name: string;
  subject: string;
  body: string;
  record_type: TemplateType;
  scope: 'personal' | 'shared';
  author_name: string | null;
  can_edit: boolean;
}
interface ListReply {
  templates: EmailTemplate[];
  can_share: boolean;
  max_templates: number;
}
interface MergeField {
  key: string;
  label: string;
  group: string;
}
interface Rendered {
  subject: string;
  body: string;
  empty: string[];
}

export const TYPE_LABEL: Record<TemplateType, string> = { any: 'Any record', lead: 'Leads', deal: 'Deals', contact: 'Contacts', company: 'Companies', quote: 'Quotes', invoice: 'Invoices' };
const KIND_LABEL: Record<RecordKind, string> = { lead: 'Lead', deal: 'Deal', contact: 'Contact', company: 'Company', quote: 'Quote', invoice: 'Invoice' };

/**
 * Email templates (CRM-41), like Bitrix24's CRM settings → Email templates: a name, a subject and a body with merge fields,
 * the kind of record it is for, and who may use it. Nothing is sent from here: a template fills the subject and description of a
 * logged email activity. Everyone can keep templates for themselves; templates for everyone need the "CRM settings" right.
 */
export function TemplatesView() {
  const [data, setData] = useState<ListReply | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [type, setType] = useState<'' | RecordKind | 'any'>('');
  const [editing, setEditing] = useState<EmailTemplate | 'new' | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, once] = useOnce();

  const load = useCallback(() => {
    api<ListReply>('/email-templates')
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch(setError);
  }, []);
  useEffect(() => {
    // Loading the templates when the page opens is what this effect is for.
    load();
  }, [load]);

  const shown = useMemo(() => (data?.templates ?? []).filter((t) => !type || t.record_type === type), [data, type]);
  const max = data?.max_templates ?? 100;
  const personalFull = (data?.templates ?? []).filter((t) => t.scope === 'personal').length >= max;
  const sharedFull = (data?.templates ?? []).filter((t) => t.scope === 'shared').length >= max;
  const limitReached = personalFull && (!data?.can_share || sharedFull);

  const remove = (t: EmailTemplate) =>
    once(async () => {
      setProblem('');
      try {
        await api(`/email-templates/${t.id}`, { method: 'DELETE' });
        setConfirmId(null);
        setNotice(`Deleted “${t.name}”.`);
        load();
      } catch (err) {
        setProblem(err instanceof Error ? err.message : 'Could not delete');
      }
    });

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div>
        <Link href="/settings" className="text-sm text-primary hover:underline">
          ← Settings
        </Link>
        <h1 className="text-3xl font-semibold">Email templates</h1>
        <p className="text-base text-ink-500">
          Write an email once and fill in the client&apos;s details with merge fields. Pick a template when you log an email on a record. Nothing is sent from here.
        </p>
      </div>

      {error ? (
        <ErrorState error={error} what="email templates" onRetry={load} />
      ) : !data ? (
        <div role="status" aria-label="Loading templates" className="flex flex-col gap-2">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 text-base">
              <span className="text-ink-700">Show</span>
              <select className="h-9 rounded-md border border-line bg-surface px-2 text-base" value={type} onChange={(e) => setType(e.target.value as typeof type)} aria-label="Show templates for">
                <option value="">All templates</option>
                {(Object.keys(TYPE_LABEL) as TemplateType[]).map((k) => (
                  <option key={k} value={k}>
                    {TYPE_LABEL[k]}
                  </option>
                ))}
              </select>
            </label>
            <Button variant="primary" className="ml-auto" disabled={limitReached} onClick={() => setEditing('new')}>
              Add template
            </Button>
          </div>
          {notice && (
            <p role="status" className="text-sm text-success-strong">
              {notice}
            </p>
          )}
          {problem && (
            <p role="alert" className="text-sm text-danger-text">
              {problem}
            </p>
          )}
          {limitReached && (
            <StateBox title="Limit reached">
              You have {max} templates of each kind that you can add. Delete some to add more.
            </StateBox>
          )}
          {data.templates.length === 0 ? (
            <StateBox
              title="No email templates yet"
              action={
                <Button variant="primary" onClick={() => setEditing('new')}>
                  Add your first template
                </Button>
              }
            >
              A template saves you typing the same email again. Use merge fields like the client&apos;s name or the deal amount, and they fill in from the record.
            </StateBox>
          ) : shown.length === 0 ? (
            <StateBox title="No templates match" action={<Button onClick={() => setType('')}>Show all templates</Button>}>
              There are no templates for this kind of record.
            </StateBox>
          ) : (
            <ul className="flex flex-col gap-2">
              {shown.map((t) => (
                <li key={t.id} className="flex flex-col gap-1 rounded-lg border border-line bg-surface p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-md font-semibold">{t.name}</span>
                    <span className="rounded-sm bg-surface-subtle px-1 text-xs text-ink-700">{TYPE_LABEL[t.record_type]}</span>
                    <span className="rounded-sm bg-surface-subtle px-1 text-xs text-ink-700">{t.scope === 'shared' ? 'Everyone' : 'Only me'}</span>
                    {t.scope === 'shared' && t.author_name && <span className="text-xs text-ink-500">by {t.author_name}</span>}
                  </div>
                  {t.subject && <p className="text-base text-ink-700">{t.subject}</p>}
                  {t.body && <p className="line-clamp-2 whitespace-pre-wrap text-sm text-ink-500">{t.body}</p>}
                  {t.can_edit ? (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <Button size="sm" onClick={() => setEditing(t)}>
                        Edit
                      </Button>
                      {confirmId === t.id ? (
                        <span className="flex items-center gap-1 text-sm">
                          Delete this template?
                          <Button size="sm" variant="danger" disabled={busy} onClick={() => void remove(t)}>
                            Yes, delete
                          </Button>
                          <Button size="sm" onClick={() => setConfirmId(null)}>
                            Keep
                          </Button>
                        </span>
                      ) : (
                        <Button size="sm" onClick={() => setConfirmId(t.id)}>
                          Delete
                        </Button>
                      )}
                    </div>
                  ) : (
                    <p className="text-xs text-ink-500">Only people with the CRM settings right can change templates for everyone.</p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {editing && data && (
        <TemplateForm
          template={editing === 'new' ? null : editing}
          canShare={data.can_share}
          sharedFull={sharedFull}
          personalFull={personalFull}
          onClose={() => setEditing(null)}
          onSaved={(msg) => {
            setEditing(null);
            setNotice(msg);
            setProblem('');
            load();
          }}
        />
      )}
    </div>
  );
}

function TemplateForm({
  template,
  canShare,
  sharedFull,
  personalFull,
  onClose,
  onSaved,
}: {
  template: EmailTemplate | null;
  canShare: boolean;
  sharedFull: boolean;
  personalFull: boolean;
  onClose: () => void;
  onSaved: (msg: string) => void;
}) {
  const [name, setName] = useState(template?.name ?? '');
  const [kind, setKind] = useState<TemplateType>(template?.record_type ?? 'any');
  const [scope, setScope] = useState<'personal' | 'shared'>(template?.scope ?? 'personal');
  const [subject, setSubject] = useState(template?.subject ?? '');
  const [body, setBody] = useState(template?.body ?? '');
  const [fields, setFields] = useState<MergeField[] | null>(null);
  const [error, setError] = useState('');
  const [busy, once] = useOnce();
  const subjectRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const last = useRef<'subject' | 'body'>('body');

  useEffect(() => {
    let live = true;
    api<{ fields: MergeField[] }>(`/email-templates/fields?record_type=${kind}`)
      .then((d) => live && setFields(d.fields))
      .catch(() => live && setFields([]));
    return () => {
      live = false;
    };
  }, [kind]);

  const groups = useMemo(() => {
    const m = new Map<string, MergeField[]>();
    for (const f of fields ?? []) m.set(f.group, [...(m.get(f.group) ?? []), f]);
    return [...m.entries()];
  }, [fields]);

  /** Puts {{field}} where the cursor was in the subject or the body. */
  const insert = (key: string) => {
    const token = `{{${key}}}`;
    if (last.current === 'subject') {
      const el = subjectRef.current;
      const at = el?.selectionStart ?? subject.length;
      const to = el?.selectionEnd ?? at;
      setSubject(`${subject.slice(0, at)}${token}${subject.slice(to)}`.slice(0, 200));
    } else {
      const el = bodyRef.current;
      const at = el?.selectionStart ?? body.length;
      const to = el?.selectionEnd ?? at;
      setBody(`${body.slice(0, at)}${token}${body.slice(to)}`);
    }
  };

  const sharedBlocked = scope === 'shared' && (template?.scope !== 'shared') && sharedFull;
  const personalBlocked = scope === 'personal' && template?.scope !== 'personal' && personalFull;

  const save = () =>
    once(async () => {
      setError('');
      if (!name.trim()) return setError('Give the template a name.');
      if (!subject.trim() && !body.trim()) return setError('Add a subject or a body.');
      try {
        const payload = { name, subject, body, record_type: kind, scope };
        if (template) await api(`/email-templates/${template.id}`, { method: 'PUT', body: payload });
        else await api('/email-templates', { method: 'POST', body: payload });
        onSaved(template ? 'Saved.' : 'Template added.');
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not save');
      }
    });

  return (
    <Modal title={template ? 'Edit template' : 'Add template'} onClose={onClose} wide>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <Labeled label="Name">
          <input className={fieldClass} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
        </Labeled>
        <Labeled label="For">
          <select className={fieldClass} value={kind} onChange={(e) => setKind(e.target.value as TemplateType)}>
            {(Object.keys(TYPE_LABEL) as TemplateType[]).map((k) => (
              <option key={k} value={k}>
                {TYPE_LABEL[k]}
              </option>
            ))}
          </select>
        </Labeled>
        <Labeled label="Who can use it">
          <select className={fieldClass} value={scope} onChange={(e) => setScope(e.target.value as 'personal' | 'shared')}>
            <option value="personal">Only me</option>
            <option value="shared" disabled={!canShare}>
              Everyone{canShare ? '' : ' (needs the CRM settings right)'}
            </option>
          </select>
        </Labeled>
        <Labeled label="Add a merge field">
          <select
            className={fieldClass}
            value=""
            disabled={!fields?.length}
            onChange={(e) => {
              if (e.target.value) insert(e.target.value);
            }}
          >
            <option value="">{fields === null ? 'Loading…' : 'Choose a field to insert'}</option>
            {groups.map(([g, list]) => (
              <optgroup key={g} label={g}>
                {list.map((f) => (
                  <option key={f.key} value={f.key}>
                    {f.label}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </Labeled>
      </div>
      <Labeled label="Subject">
        <input ref={subjectRef} className={fieldClass} value={subject} maxLength={200} onFocus={() => (last.current = 'subject')} onChange={(e) => setSubject(e.target.value)} />
      </Labeled>
      <Labeled label="Body">
        <textarea ref={bodyRef} className={cn(fieldClass, 'h-40 py-2')} value={body} maxLength={4000} onFocus={() => (last.current = 'body')} onChange={(e) => setBody(e.target.value)} />
      </Labeled>
      <p className="text-sm text-ink-500">
        Merge fields look like {'{{client_name}}'}. Where a record has nothing for a field, it is left out and the text around it is tidied. Plain text only: tags are removed when you save.
      </p>
      <Preview kind={kind} subject={subject} body={body} />
      {(sharedBlocked || personalBlocked) && (
        <p role="status" className="text-sm text-danger-text">
          You have reached the limit of {scope === 'shared' ? 'templates for everyone' : 'templates of your own'}. Delete one first.
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-danger-text">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button variant="primary" disabled={busy || sharedBlocked || personalBlocked} onClick={() => void save()}>
          {busy ? 'Saving…' : template ? 'Save' : 'Add template'}
        </Button>
        <Button onClick={onClose}>Cancel</Button>
      </div>
    </Modal>
  );
}

/** Tries the unsaved template on a record the person picks, using the same server rule an activity uses. */
function Preview({ kind, subject, body }: { kind: TemplateType; subject: string; body: string }) {
  const [target, setTarget] = useState<RecordKind>(kind === 'any' ? 'lead' : kind);
  const [q, setQ] = useState('');
  const [results, setResults] = useState<{ id: string; name: string; detail: string | null }[] | null>(null);
  const [picked, setPicked] = useState<{ id: string; name: string } | null>(null);
  const [out, setOut] = useState<Rendered | null>(null);
  const [error, setError] = useState('');
  const [busy, once] = useOnce();

  useEffect(() => {
    // A template for one kind of record is tried on that kind.
    if (kind !== 'any') {
      setTarget(kind);
      setPicked(null);
      setOut(null);
    }
  }, [kind]);

  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      api<{ results: { id: string; name: string; detail: string | null }[] }>(`/email-templates/records?record_type=${target}&q=${encodeURIComponent(q)}`)
        .then((d) => live && setResults(d.results))
        .catch(() => live && setResults([]));
    }, 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [target, q]);

  const run = (rec: { id: string; name: string }) =>
    once(async () => {
      setError('');
      setPicked(rec);
      try {
        setOut(await api<Rendered>('/email-templates/preview', { method: 'POST', body: { subject, body, record_type: kind, target_type: target, record_id: rec.id } }));
      } catch (err) {
        setOut(null);
        setError(err instanceof Error ? err.message : 'Could not preview');
      }
    });

  return (
    <fieldset className="flex flex-col gap-2 rounded-md border border-line p-3">
      <legend className="px-1 text-sm font-medium text-ink-700">Preview on a record</legend>
      <div className="flex flex-wrap items-center gap-2">
        {kind === 'any' && (
          <select
            aria-label="Kind of record to preview on"
            className="h-9 rounded-md border border-line bg-surface px-2 text-base"
            value={target}
            onChange={(e) => {
              setTarget(e.target.value as RecordKind);
              setPicked(null);
              setOut(null);
            }}
          >
            {(Object.keys(KIND_LABEL) as RecordKind[]).map((k) => (
              <option key={k} value={k}>
                {KIND_LABEL[k]}
              </option>
            ))}
          </select>
        )}
        <input aria-label="Search records to preview on" className="h-9 min-w-48 flex-1 rounded-md border border-line bg-surface px-3 text-base" placeholder={`Search ${KIND_LABEL[target].toLowerCase()}s`} value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {results === null ? (
        <p className="text-sm text-ink-500">Loading…</p>
      ) : results.length === 0 ? (
        <p className="text-sm text-ink-500">No {KIND_LABEL[target].toLowerCase()}s found. Add one to see how the template fills in.</p>
      ) : (
        <ul className="flex flex-wrap gap-2">
          {results.map((r) => (
            <li key={r.id}>
              <Button size="sm" variant={picked?.id === r.id ? 'primary' : 'secondary'} disabled={busy} onClick={() => void run(r)}>
                {r.name}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p role="alert" className="text-sm text-danger-text">
          {error}
        </p>
      )}
      {out && (
        <div className="flex flex-col gap-1 rounded-md bg-surface-subtle p-3 text-base" aria-label="Preview">
          <p className="font-medium">{out.subject || <span className="text-ink-500">(no subject)</span>}</p>
          <p className="whitespace-pre-wrap">{out.body}</p>
          {out.empty.length > 0 && <p className="text-sm text-ink-500">Nothing to fill in for: {out.empty.join(', ')}. They are left out.</p>}
        </div>
      )}
    </fieldset>
  );
}
