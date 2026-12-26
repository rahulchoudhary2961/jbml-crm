'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button, Labeled, Modal, Skeleton, fieldClass } from '@/components/ui';
import { api } from '@/lib/api';
import { useOnce } from '@/lib/use-once';

type Choice = { id: string; name: string };
const day = (iso: string) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' }).format(new Date(iso));

/** A web form for this deal's contact only (CRM-01): it greets them, fills in their name and company, and the answers are saved on the deal. */
export function PersonalLinkDialog({ dealId, onClose }: { dealId: string; onClose: () => void }) {
  const [forms, setForms] = useState<Choice[] | null>(null);
  const [form, setForm] = useState('');
  const [link, setLink] = useState<{ url: string; expires_at: string } | null>(null);
  const [error, setError] = useState('');
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState('');
  const [busy, once] = useOnce();

  const load = useCallback(() => {
    api<{ forms: Choice[] }>('/web-forms/personal-links/forms')
      .then((r) => { setForms(r.forms); setForm(r.forms[0]?.id ?? ''); setFailed(false); })
      .catch(() => setFailed(true));
  }, []);
  useEffect(() => load(), [load]);

  const make = () =>
    once(async () => {
      setError('');
      try {
        const r = await api<{ path: string; expires_at: string }>('/web-forms/personal-links', { method: 'POST', body: { form_id: form, deal_id: dealId } });
        setLink({ url: window.location.origin + r.path, expires_at: r.expires_at });
        setCopied('');
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not make the link');
      }
    });
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link!.url);
      setCopied('Copied.');
    } catch {
      setCopied('Could not copy. Select the link and copy it yourself.');
    }
  };

  return (
    <Modal title="Personal form link" onClose={onClose}>
      <p className="text-sm text-ink-500">The form opens with this contact’s name and company filled in, and the answers are saved on this deal. The link works for 14 days. Send it only to this contact: anyone who has it sees those names.</p>
      {failed ? (
        <div role="alert" className="flex flex-col gap-2 text-sm"><p className="text-danger-text">Could not load your forms.</p><Button size="sm" className="self-start" onClick={load}>Try again</Button></div>
      ) : forms === null ? (
        <div role="status" aria-label="Loading"><Skeleton className="h-9" /></div>
      ) : forms.length === 0 ? (
        <p className="text-sm text-ink-700">There is no open form yet. Someone who manages CRM settings can make one in Settings → Web forms.</p>
      ) : (
        <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void make(); }}>
          <Labeled label="Form">
            <select className={fieldClass} value={form} onChange={(e) => { setForm(e.target.value); setLink(null); }}>{forms.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select>
          </Labeled>
          {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
          {link ? (
            <div className="flex flex-col gap-2">
              <Labeled label={`Link, works until ${day(link.expires_at)}`}><input readOnly className={fieldClass} value={link.url} onFocus={(e) => e.target.select()} /></Labeled>
              <div className="flex items-center gap-2"><Button variant="primary" onClick={() => void copy()}>Copy link</Button><span role="status" className="text-sm">{copied}</span></div>
            </div>
          ) : (
            <Button type="submit" variant="primary" loading={busy}>Make the link</Button>
          )}
        </form>
      )}
    </Modal>
  );
}
