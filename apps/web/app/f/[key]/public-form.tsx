'use client';

import { useEffect, useState } from 'react';
import { Button, Card, Input } from '@/components/ui';
import { useOnce } from '@/lib/use-once';

/** Public lead form (CRM-01). Anyone with the link can send an enquiry; it becomes a lead. */
export function PublicForm({ formKey }: { formKey: string }) {
  const [info, setInfo] = useState<{ company: string; form_name: string; thank_you: string | null } | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [form, setForm] = useState({ name: '', phone: '', email: '', message: '', website: '' });
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    fetch(`/api/public/forms/${encodeURIComponent(formKey)}`)
      .then(async (r) => {
        if (!r.ok) throw new Error();
        setInfo(await r.json());
      })
      .catch(() => setUnavailable(true));
  }, [formKey]);

  // One save at a time: a double click must not create two records.
  const [, once] = useOnce();
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSending(true);
    setError('');
    try {
      const r = await fetch(`/api/public/forms/${encodeURIComponent(formKey)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // The campaign link's UTM tags travel with the enquiry, so the lead shows where it came from.
        body: JSON.stringify({ ...form, ...Object.fromEntries(['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'].map((k) => [k, new URLSearchParams(window.location.search).get(k)]).filter(([, v]) => v)) }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.message || 'Could not send. Please try again.');
      setSent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-surface-subtle p-4">
      <Card className="w-full max-w-md p-6">
        {unavailable ? (
          <p role="alert" className="text-base text-ink-700">
            This form is not available any more.
          </p>
        ) : !info ? (
          <p role="status" className="text-ink-500">
            Loading…
          </p>
        ) : sent ? (
          <div role="status" className="flex flex-col gap-2">
            <h1 className="text-2xl font-semibold">Thank you</h1>
            <p className="text-base text-ink-700">{info.thank_you || `${info.company} has your message and will get back to you soon.`}</p>
          </div>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); void once(async () => submit(e)); }} className="flex flex-col gap-4">
            <div>
              <h1 className="text-2xl font-semibold">{info.company}</h1>
              <p className="text-sm text-ink-500">{info.form_name}</p>
            </div>
            <Input label="Your name" id="name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoComplete="name" required />
            <Input label="Mobile number" id="phone" type="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} autoComplete="tel" placeholder="98765 43210" />
            <Input label="Email" id="email" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} autoComplete="email" />
            <label className="flex flex-col gap-1">
              <span className="text-sm font-medium text-ink-700">How can we help?</span>
              <textarea className="min-h-24 rounded-md border border-line bg-surface px-3 py-2 text-base" value={form.message} onChange={(e) => setForm({ ...form, message: e.target.value })} />
            </label>
            {/* Hidden from people; bots that fill it in are ignored. */}
            <input type="text" name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden" value={form.website} onChange={(e) => setForm({ ...form, website: e.target.value })} />
            <p className="text-xs text-ink-500">Give a mobile number or an email so we can reply.</p>
            {error && (
              <p role="alert" className="text-sm text-danger-text">
                {error}
              </p>
            )}
            <Button type="submit" variant="primary" disabled={sending}>
              {sending ? 'Sending…' : 'Send'}
            </Button>
          </form>
        )}
      </Card>
    </div>
  );
}
