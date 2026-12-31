'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { SellerSelect } from '@/components/crm/SellerSelect';
import { Button, Labeled, Modal, Skeleton, fieldClass } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { apiFile, fileBase, printBlob, publicLink, saveBlob, type DocPreview, type DocRecordType, type DocTemplateSummary, type SavedDocument } from '@/lib/documents';
import { formatDateTime } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
import { ErrorState, StateBox } from '@/app/(workspace)/tasks/task-ui';

const PREVIEW =
  'rounded-md border border-line bg-surface p-4 text-sm [&_h2]:text-xl [&_h2]:font-semibold [&_h3]:font-semibold [&_p]:my-1 [&_table]:my-2 [&_table]:w-full [&_th]:border-b [&_th]:border-line [&_th]:py-1 [&_th]:text-left [&_td]:border-b [&_td]:border-line [&_td]:py-1 [&_.r]:text-right [&_th.r]:text-right [&_.muted]:text-ink-500 [&_.head]:flex [&_.head]:items-center [&_.head]:gap-3 [&_.head]:border-b [&_.head]:border-line [&_.head]:pb-2 [&_.gap]:h-2 [&_.sum]:ml-auto [&_.sum]:w-1/2 [&_.b]:font-semibold [&_img]:h-16 [&_img]:w-auto [&_.qr_img]:h-24 [&_.sign]:text-right';

/**
 * Documents of a deal, quote or invoice (CRM-40): the saved ones with download, print, a public link and delete, and a dialog to make
 * a new one from a template. Anyone who may see the record can make a document; saving and deleting need the right to change it.
 */
export function DocumentsPanel({ type, id, onChanged }: { type: DocRecordType; id: string; onChanged?: () => void }) {
  const [docs, setDocs] = useState<SavedDocument[] | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [making, setMaking] = useState(false);
  const [notice, setNotice] = useState('');
  const [problem, setProblem] = useState('');
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [busy, once] = useOnce();

  const load = useCallback(() => {
    api<{ documents: SavedDocument[]; can_edit: boolean }>(`/documents?record_type=${type}&record_id=${id}`)
      .then((d) => {
        setDocs(d.documents);
        setCanEdit(d.can_edit);
        setError(null);
      })
      .catch(setError);
  }, [type, id]);
  useEffect(() => {
    // Loading the list when the record opens is what this effect is for.
    load();
  }, [load]);

  const act = (fn: () => Promise<string | void>) =>
    once(async () => {
      setNotice('');
      setProblem('');
      try {
        const msg = await fn();
        if (msg) setNotice(msg);
      } catch (err) {
        setProblem(err instanceof Error ? err.message : 'Something went wrong');
      }
    });

  const download = (d: SavedDocument, format: 'pdf' | 'docx') =>
    act(async () => saveBlob(await apiFile(`/documents/${d.id}/file?format=${format}`), `${fileBase(d.name)}.${format}`));
  const print = (d: SavedDocument) => act(async () => printBlob(await apiFile(`/documents/${d.id}/file?format=pdf`)));
  const copyLink = (d: SavedDocument) =>
    act(async () => {
      let token = d.link_token;
      if (!token) {
        token = (await api<{ link_token: string | null }>(`/documents/${d.id}/link`, { method: 'PUT', body: { enabled: true } })).link_token;
        load();
      }
      if (!token) throw new Error('Could not make the link');
      try {
        await navigator.clipboard.writeText(publicLink(token));
        return 'Link copied. Anyone who has it can read and download the document, without signing in.';
      } catch {
        return `Link: ${publicLink(token)}`;
      }
    });
  const unlink = (d: SavedDocument) =>
    act(async () => {
      await api(`/documents/${d.id}/link`, { method: 'PUT', body: { enabled: false } });
      load();
      return 'The link is turned off. It will not work again.';
    });
  const remove = (d: SavedDocument) =>
    act(async () => {
      await api(`/documents/${d.id}`, { method: 'DELETE' });
      setConfirmId(null);
      load();
      onChanged?.();
      return `Deleted “${d.name}”.`;
    });

  return (
    <section aria-label="Documents" className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-md font-semibold">Documents</h3>
        <Button size="sm" onClick={() => setMaking(true)} disabled={!docs && !error}>
          New document
        </Button>
      </div>
      {notice && <p role="status" className="break-all text-sm text-success-strong">{notice}</p>}
      {problem && <p role="alert" className="text-sm text-danger-text">{problem}</p>}
      {error ? (
        error instanceof ApiError && error.status === 404 ? (
          <StateBox title="You don't have access">You can only see documents of records you can see.</StateBox>
        ) : (
          <ErrorState error={error} what="documents" onRetry={load} />
        )
      ) : !docs ? (
        <div role="status" aria-label="Loading documents" className="flex flex-col gap-2">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : docs.length === 0 ? (
        <StateBox title="No documents yet" action={<Button onClick={() => setMaking(true)}>Make the first one</Button>}>
          Pick a template and the details fill in from this {type}. You can change the text, then save it as a PDF or Word file.
        </StateBox>
      ) : (
        <>
          {docs.length >= 200 && <p className="text-sm text-warning-strong">The list shows the 200 newest documents. Delete old ones to see more.</p>}
          <ul className="flex flex-col divide-y divide-line">
            {docs.map((d) => (
              <li key={d.id} className="flex flex-col gap-1 py-2">
                <span className="text-base font-medium">{d.name}</span>
                <span className="text-xs text-ink-500">
                  {d.template_name} · {formatDateTime(d.created_at)} · {d.user_name ?? 'Someone'}
                  {d.link_token ? ' · Link on' : ''}
                </span>
                <span className="flex flex-wrap gap-1">
                  <Button size="sm" disabled={busy} onClick={() => void download(d, 'pdf')}>PDF</Button>
                  <Button size="sm" disabled={busy} onClick={() => void download(d, 'docx')}>DOCX</Button>
                  <Button size="sm" disabled={busy} onClick={() => void print(d)}>Print</Button>
                  {canEdit && <Button size="sm" disabled={busy} onClick={() => void copyLink(d)}>Copy link</Button>}
                  {canEdit && d.link_token && <Button size="sm" disabled={busy} onClick={() => void unlink(d)}>Turn off link</Button>}
                  {canEdit &&
                    (confirmId === d.id ? (
                      <>
                        <Button size="sm" variant="danger" disabled={busy} onClick={() => void remove(d)}>Yes, delete</Button>
                        <Button size="sm" onClick={() => setConfirmId(null)}>Keep</Button>
                      </>
                    ) : (
                      <Button size="sm" onClick={() => setConfirmId(d.id)}>Delete</Button>
                    ))}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      {making && (
        <MakeDialog
          type={type}
          id={id}
          onClose={() => setMaking(false)}
          onSaved={() => {
            setMaking(false);
            setNotice('Document saved.');
            load();
            onChanged?.();
          }}
        />
      )}
    </section>
  );
}

/** Pick a template, see the filled preview, change the text if needed, and save. */
function MakeDialog({ type, id, onClose, onSaved }: { type: DocRecordType; id: string; onClose: () => void; onSaved: () => void }) {
  const [templates, setTemplates] = useState<DocTemplateSummary[] | null>(null);
  const [key, setKey] = useState('');
  /** A deal's document can be of any of our companies; a quote's or invoice's is of the one that issued it (CRM-11). */
  const [seller, setSeller] = useState<string | null | undefined>(undefined);
  /** Which of the client's details it has: undefined is their default. */
  const [detailSet, setDetailSet] = useState<string | null | undefined>(undefined);
  const [preview, setPreview] = useState<DocPreview | null>(null);
  const [text, setText] = useState('');
  const [values, setValues] = useState<Record<string, string>>({});
  const [name, setName] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [problem, setProblem] = useState('');
  const [html, setHtml] = useState('');
  const [busy, once] = useOnce();
  const seq = useRef(0);

  useEffect(() => {
    api<{ templates: DocTemplateSummary[] }>(`/documents/templates?record_type=${type}&record_id=${id}`)
      .then((d) => {
        setTemplates(d.templates);
        if (d.templates[0]) setKey(d.templates[0].key);
      })
      .catch(setError);
  }, [type, id]);

  // Fill the chosen template from the record.
  useEffect(() => {
    if (!key) return;
    const n = ++seq.current;
    api<DocPreview>('/documents/preview', { method: 'POST', body: { record_type: type, record_id: id, template_key: key, own_company_id: seller, detail_set_id: detailSet } })
      .then((p) => {
        if (n !== seq.current) return;
        setPreview(p);
        setText(p.content);
        setHtml(p.html);
        setName(p.name);
        setValues(Object.fromEntries((p.fields ?? []).map((f) => [f.key, f.value])));
        setProblem('');
      })
      .catch((err: Error) => n === seq.current && setProblem(err.message));
  }, [key, type, id, seller, detailSet]);

  // Draw the text again as it is edited.
  useEffect(() => {
    if (!preview || preview.template.format !== 'text' || text === preview.content) return;
    const n = ++seq.current;
    const t = setTimeout(() => {
      api<DocPreview>('/documents/preview', { method: 'POST', body: { record_type: type, record_id: id, template_key: key, content: text, own_company_id: seller, detail_set_id: detailSet } })
        .then((p) => n === seq.current && setHtml(p.html))
        .catch(() => {});
    }, 400);
    return () => clearTimeout(t);
  }, [text, preview, key, type, id, seller, detailSet]);

  const save = () =>
    once(async () => {
      setProblem('');
      try {
        await api('/documents', {
          method: 'POST',
          body: { record_type: type, record_id: id, template_key: key, name, own_company_id: seller, detail_set_id: detailSet, ...(preview?.template.format === 'docx' ? { values } : { content: text }) },
        });
        onSaved();
      } catch (err) {
        setProblem(err instanceof Error ? err.message : 'Could not save');
      }
    });

  return (
    <Modal title="New document" onClose={onClose} wide>
      {error ? (
        <ErrorState error={error} what="templates" onRetry={() => window.location.reload()} />
      ) : !templates ? (
        <div role="status" aria-label="Loading templates" className="flex flex-col gap-2">
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-40 w-full" />
        </div>
      ) : templates.length === 0 ? (
        <StateBox title="No templates">There are no templates for this kind of record. An admin can add one in Settings → Document templates.</StateBox>
      ) : (
        <>
          <Labeled label="Template">
            <select className={fieldClass} value={key} onChange={(e) => setKey(e.target.value)}>
              {templates.map((t) => (
                <option key={t.key} value={t.key}>
                  {t.name}
                  {t.format === 'docx' ? ' (Word file)' : ''}
                </option>
              ))}
            </select>
          </Labeled>
          {type === 'deal' && <SellerSelect value={seller} onChange={setSeller} hint="Changing it fills the text in again." />}
          {type === 'deal' && !!preview?.bill_sets.length && (
            <Labeled label="Client’s details">
              <select className={fieldClass} value={(detailSet === undefined ? preview.detail_set_id : detailSet) ?? 'main'} onChange={(e) => setDetailSet(e.target.value === 'main' ? null : e.target.value)}>
                {preview.bill_sets.map((s) => <option key={s.id ?? 'main'} value={s.id ?? 'main'}>{s.name}{s.gstin ? ` · ${s.gstin}` : ' · no GSTIN'}</option>)}
              </select>
            </Labeled>
          )}
          {problem && <p role="alert" className="text-sm text-danger-text">{problem}</p>}
          {!preview && !problem && <Skeleton className="h-40 w-full" />}
          {preview && (
            <>
              <Labeled label="Name">
                <input className={fieldClass} value={name} maxLength={160} onChange={(e) => setName(e.target.value)} />
              </Labeled>
              {preview.template.format === 'text' ? (
                <Labeled label="Text (you can change it before saving)">
                  <textarea aria-label="Document text" className="min-h-40 rounded-md border border-line bg-surface px-3 py-2 font-mono text-sm" value={text} onChange={(e) => setText(e.target.value)} />
                </Labeled>
              ) : (
                <>
                  <p className="text-sm text-ink-500">This template is a Word file. Change a value below if you need to. The PDF uses the standard layout; the Word file keeps yours.</p>
                  {(preview.fields ?? []).map((f) => (
                    <Labeled key={f.key} label={f.key}>
                      {(values[f.key] ?? '').includes('\n') ? (
                        <textarea className="min-h-20 rounded-md border border-line bg-surface px-3 py-2 text-base" value={values[f.key] ?? ''} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })} />
                      ) : (
                        <input className={fieldClass} value={values[f.key] ?? ''} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })} />
                      )}
                    </Labeled>
                  ))}
                </>
              )}
              <p className="text-sm font-medium text-ink-700">Preview</p>
              {/* The server escapes every character of text and builds the images itself, so this markup holds nothing a person typed as markup. */}
              <div aria-label="Document preview" className={PREVIEW} dangerouslySetInnerHTML={{ __html: html }} />
              {!preview.can_save && <p role="status" className="text-sm text-warning-strong">You can look at this document but your role does not let you save one on this {type}.</p>}
              <div className="flex justify-end gap-2">
                <Button onClick={onClose}>Cancel</Button>
                <Button variant="primary" disabled={busy || !preview.can_save || !name.trim()} onClick={() => void save()}>
                  Save document
                </Button>
              </div>
            </>
          )}
        </>
      )}
    </Modal>
  );
}
