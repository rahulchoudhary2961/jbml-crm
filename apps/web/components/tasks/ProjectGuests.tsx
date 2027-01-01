'use client';

import { Copy, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Button, confirmAction, fieldClass } from '@/components/ui';
import { api, formatDate, type Person, personById } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';

interface Invitation { id: string; method: 'email' | 'phone'; target: string; invited_by: string; created_at: string; expires_at: string }
interface Invites { link: { token: string } | null; invitations: Invitation[] }
interface Sent { method: 'email' | 'phone'; target: string; token: string; sent: boolean; expires_in_days: number }

const address = (token: string) => `${window.location.origin}/join/guest?token=${token}`;

/** Inviting people from outside into a project (25990723, COL-10): by a link that can be refreshed, or one person by phone number or email. */
export function InviteGuests({ projectId, people, onInvited }: { projectId: string; people: Person[]; /** The project and its main chat are marked in green from the first invitation. */ onInvited: () => void }) {
  const [data, setData] = useState<Invites | null>(null);
  const [contact, setContact] = useState('');
  const [sent, setSent] = useState<Sent | null>(null);
  const [said, setSaid] = useState('');
  const [error, setError] = useState('');
  const [busy, once] = useOnce();
  const url = `/projects/${projectId}/guests`;
  const load = useCallback(() => api<Invites>(url).then(setData), [url]);
  useEffect(() => { load().catch((e) => setError(e instanceof Error ? e.message : 'Could not load the invitations')); }, [load]);
  const run = (fn: () => Promise<void>) => void once(async () => {
    setError('');
    setSaid('');
    try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : 'That did not work. Try again.'); }
  });
  const copy = async (token: string, done: string) => {
    try { await navigator.clipboard.writeText(address(token)); setSaid(done); } catch { setSaid(`Copy this link: ${address(token)}`); }
  };
  const link = (fresh: boolean) => run(async () => {
    if (fresh && !(await confirmAction('Make a new link? The one you shared before stops working.', { confirmLabel: 'Make a new link' }))) return;
    const { token } = await api<{ token: string }>(`${url}/link`, { method: 'POST', body: { fresh } });
    await copy(token, fresh ? 'New link copied. The link before it no longer works.' : 'Link copied. Send it to the guest by email or in a messenger.');
    await load();
    onInvited();
  });

  return (
    <div className="flex flex-col gap-4">
      <p className="text-base text-ink-500">Guests are people from outside, such as clients, contractors and vendors. They can chat, work on tasks and join meetings in this project, and see nothing else of the company.</p>
      <section aria-labelledby="guest-link-h" className="flex flex-col gap-2">
        <h3 id="guest-link-h" className="text-sm font-medium text-ink-700">By link</h3>
        <div className="flex flex-wrap items-center gap-2">
          <Button disabled={busy} leadingIcon={<Copy size={14} aria-hidden />} onClick={() => link(false)}>Copy link</Button>
          {data?.link && <Button disabled={busy} aria-label="Refresh the link" title="Make a new link: the one before stops working" className="px-2" leadingIcon={<RefreshCw size={14} aria-hidden />} onClick={() => link(true)} />}
          <span className="text-sm text-ink-500">Anyone with the link can join the project as a guest.</span>
        </div>
      </section>
      <form
        className="flex flex-col gap-2" onSubmit={(e) => {
          e.preventDefault();
          run(async () => {
            setSent(null);
            const s = await api<Sent>(url, { method: 'POST', body: { contact } });
            setSent(s);
            setContact('');
            await load();
            onInvited();
          });
        }}
      >
        <label className="flex flex-col gap-1 text-sm font-medium text-ink-700">
          By phone number or email
          <span className="flex gap-2">
            <input required maxLength={320} autoComplete="off" placeholder="+91 98765 43210 or name@company.in" className={fieldClass} value={contact} onChange={(e) => setContact(e.target.value)} />
            <Button type="submit" variant="primary" loading={busy} disabled={!contact.trim()}>Invite</Button>
          </span>
        </label>
      </form>
      {sent && (
        <div role="status" className="flex flex-col gap-2 rounded-md border border-info-line bg-info-faint p-3 text-base text-info-strong">
          <p>{sent.sent ? `The invitation for ${sent.target} is queued to go out by email. You can also send the link yourself.` : sent.method === 'phone' ? `No SMS goes out yet, because no SMS service is connected. Send this link to ${sent.target} yourself, for example on WhatsApp.` : `The email to ${sent.target} could not be sent. Send this link yourself.`} It works once, for {sent.expires_in_days} days.</p>
          <p className="break-all text-sm">{address(sent.token)}</p>
          <div><Button size="sm" onClick={() => void copy(sent.token, 'Invitation link copied.')}>Copy this invitation</Button></div>
        </div>
      )}
      {said && <p role="status" className="break-all text-base text-success-strong">{said}</p>}
      {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
      {!!data?.invitations.length && (
        <section aria-labelledby="guest-open-h">
          <h3 id="guest-open-h" className="text-sm font-medium text-ink-700">Waiting for an answer</h3>
          <ul className="divide-y divide-line">
            {data.invitations.map((i) => (
              <li key={i.id} className="flex items-center justify-between gap-2 py-2 text-base">
                <span className="min-w-0"><span className="block truncate">{i.target}</span><span className="text-sm text-ink-500">Invited by {personById(people, i.invited_by)?.name ?? 'someone'}, until {formatDate(i.expires_at)}</span></span>
                <Button size="sm" disabled={busy} aria-label={`Cancel the invitation of ${i.target}`} onClick={() => run(async () => { if (await confirmAction(`Cancel the invitation of ${i.target}?`, { confirmLabel: 'Cancel invitation', cancelLabel: 'Keep it' })) { await api(`${url}/${i.id}`, { method: 'DELETE' }); await load(); onInvited(); } })}>Cancel</Button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
