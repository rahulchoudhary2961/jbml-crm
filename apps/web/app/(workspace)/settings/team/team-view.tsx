'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Avatar, Button, StatusChip } from '@/components/ui';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/tasks';
import { refreshMe } from '@/lib/session';
import { ErrorState, StateBox } from '../../tasks/task-ui';
import { useOnce } from '@/lib/use-once';

interface Member {
  id: string;
  email: string;
  role: 'owner' | 'admin' | 'member';
  status: 'active' | 'deactivated';
  name: string;
  initials: string;
  joined_at: string;
}
interface Invite {
  id: string;
  email: string;
  role: string;
  created_at: string;
  expires_at: string;
}
interface Team {
  my_role: 'owner' | 'admin' | 'member';
  members: Member[];
  invites: Invite[];
  seats: { used: number; pending: number; seat_limit: number; admins: number; admin_limit: number; free: number };
}

const field = 'h-9 rounded-md border border-line bg-surface px-3 text-base focus-visible:outline-none focus-visible:ring';

/** Team and invites (ADM-01, ADM-03, ADM-04). */
export function TeamView() {
  const [team, setTeam] = useState<Team | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error' | 'limit'; text: string } | null>(null);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'member' | 'admin'>('member');
  const [link, setLink] = useState<{ email: string; url: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [leaving, setLeaving] = useState<Member | null>(null);
  const [handTo, setHandTo] = useState('');

  const load = useCallback(async () => {
    try {
      setTeam(await api<Team>('/team'));
      setError(null);
    } catch (err) {
      setError(err);
    }
  }, []);

  useEffect(() => {
    // Loading data from the API when the page opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    try {
      await fn();
      setNotice(ok ? { tone: 'ok', text: ok } : null);
    } catch (err) {
      const e = err as { status?: number; message?: string };
      setNotice({ tone: e.status === 402 ? 'limit' : 'error', text: e.message ?? 'Something went wrong' });
    }
    await load();
    void refreshMe();
  };

  // One save at a time: a double click must not create two records.
  const [, once] = useOnce();
  const invite = async (e: React.FormEvent) => {
    e.preventDefault();
    await run(async () => {
      const r = await api<{ token: string; invite: Invite }>('/team/invites', { method: 'POST', body: { email, role } });
      setLink({ email: r.invite.email, url: `${window.location.origin}/join?token=${r.token}` });
      setCopied(false);
      setEmail('');
    });
  };

  if (error) {
    return (
      <div className="mx-auto max-w-design">
        <ErrorState error={error} onRetry={() => void load()} what="team" />
      </div>
    );
  }
  if (!team) {
    return (
      <div role="status" className="mx-auto max-w-design rounded-lg border border-line bg-surface p-6 text-center text-ink-500">
        Loading team…
      </div>
    );
  }

  const admin = team.my_role === 'owner' || team.my_role === 'admin';
  const { seats } = team;
  const active = team.members.filter((m) => m.status === 'active');

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold">Team</h1>
          <p className="text-base text-ink-500">
            {seats.used} of {seats.seat_limit} seats used
            {seats.pending ? ` · ${seats.pending} invite${seats.pending === 1 ? '' : 's'} waiting` : ''} · {seats.admins} of{' '}
            {seats.admin_limit} admin{seats.admin_limit === 1 ? '' : 's'}
          </p>
        </div>
        <Link href="/settings/billing" className="inline-flex h-9 items-center rounded-md border border-line bg-surface px-3 text-base font-medium hover:bg-surface-subtle">
          Plan and seats
        </Link>
      </div>

      {notice && (
        <div
          role={notice.tone === 'ok' ? 'status' : 'alert'}
          className={
            notice.tone === 'ok'
              ? 'rounded-lg border border-success-line bg-success-subtle p-3 text-base'
              : 'rounded-lg border border-danger-line bg-danger-faint p-3 text-base text-danger-strong'
          }
        >
          {notice.text}
          {notice.tone === 'limit' && (
            <>
              {' '}
              <Link href="/settings/billing" className="font-medium text-primary underline">
                See plans and seats
              </Link>
            </>
          )}
        </div>
      )}

      {admin ? (
        <section className="rounded-lg border border-line bg-surface p-4" aria-labelledby="invite-h">
          <h2 id="invite-h" className="mb-2 text-md font-semibold">
            Invite someone
          </h2>
          {seats.free <= 0 ? (
            <p className="text-base text-ink-700">
              All seats are in use.{' '}
              <Link href="/settings/billing" className="font-medium text-primary underline">
                Add seats
              </Link>{' '}
              or deactivate someone to invite more people.
            </p>
          ) : (
            <form onSubmit={(e) => { e.preventDefault(); void once(async () => invite(e)); }} className="flex flex-wrap items-end gap-2">
              <label className="flex flex-col gap-1">
                <span className="text-sm font-medium text-ink-700">Email</span>
                <input type="email" required className={`${field} w-72`} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="colleague@company.in" />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-sm font-medium text-ink-700">Role</span>
                <select className={field} value={role} onChange={(e) => setRole(e.target.value as 'member' | 'admin')}>
                  <option value="member">Member</option>
                  <option value="admin" disabled={seats.admins >= seats.admin_limit}>
                    Admin{seats.admins >= seats.admin_limit ? ' (plan limit reached)' : ''}
                  </option>
                </select>
              </label>
              <Button type="submit" variant="primary">
                Create invite link
              </Button>
            </form>
          )}
          {link && (
            <div className="mt-3 flex flex-col gap-2 rounded-md border border-line bg-surface-subtle p-3">
              <p className="text-base">
                Send this link to <span className="font-medium">{link.email}</span>. It works once and expires in 7 days.
              </p>
              <div className="flex flex-wrap gap-2">
                <input readOnly aria-label="Invite link" value={link.url} className={`${field} min-w-0 flex-1 text-sm`} onFocus={(e) => e.target.select()} />
                <Button
                  onClick={() => {
                    void navigator.clipboard?.writeText(link.url).then(() => setCopied(true));
                  }}
                >
                  {copied ? 'Copied' : 'Copy link'}
                </Button>
                <a
                  className="inline-flex h-9 items-center rounded-md border border-line bg-surface px-3 text-base font-medium hover:bg-surface-subtle"
                  href={`https://wa.me/?text=${encodeURIComponent(`Join our workspace: ${link.url}`)}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  Share on WhatsApp
                </a>
                <a
                  className="inline-flex h-9 items-center rounded-md border border-line bg-surface px-3 text-base font-medium hover:bg-surface-subtle"
                  href={`mailto:${link.email}?subject=${encodeURIComponent('Join our workspace')}&body=${encodeURIComponent(`Join us here: ${link.url}`)}`}
                >
                  Email it
                </a>
              </div>
            </div>
          )}
        </section>
      ) : (
        <StateBox title="Only the owner and admins can invite people">Ask an admin to invite colleagues or change roles.</StateBox>
      )}

      <section className="overflow-x-auto rounded-lg border border-line bg-surface" aria-label="People">
        <table className="w-full text-sm">
          <thead className="bg-surface-subtle text-ink-500">
            <tr>
              <th className="p-3 text-left">Person</th>
              <th className="p-3 text-left">Role</th>
              <th className="p-3 text-left">Status</th>
              <th className="p-3 text-left">Joined</th>
              {admin && <th className="p-3 text-right">Actions</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {team.members.map((m) => (
              <tr key={m.id}>
                <td className="p-3">
                  <div className="flex items-center gap-2">
                    <Avatar size="md" initials={m.initials} tone={m.status === 'active' ? 'info' : 'neutral'} />
                    <div>
                      <p className="font-medium text-ink">{m.name}</p>
                      <p className="text-xs text-ink-500">{m.email}</p>
                    </div>
                  </div>
                </td>
                <td className="p-3">
                  {admin && m.role !== 'owner' && m.status === 'active' ? (
                    <select
                      aria-label={`Role for ${m.name}`}
                      className={`${field} h-8 text-sm`}
                      value={m.role}
                      onChange={(e) => void run(() => api(`/team/members/${m.id}`, { method: 'PUT', body: { role: e.target.value } }), `${m.name} is now ${e.target.value === 'admin' ? 'an admin' : 'a member'}.`)}
                    >
                      <option value="member">Member</option>
                      <option value="admin">Admin</option>
                    </select>
                  ) : (
                    <span className="capitalize">{m.role}</span>
                  )}
                </td>
                <td className="p-3">
                  <StatusChip tone={m.status === 'active' ? 'success' : 'neutral'}>{m.status === 'active' ? 'Active' : 'Deactivated'}</StatusChip>
                </td>
                <td className="p-3 text-ink-500">{formatDate(m.joined_at)}</td>
                {admin && (
                  <td className="p-3 text-right">
                    {m.role !== 'owner' &&
                      (m.status === 'active' ? (
                        <Button
                          size="sm"
                          onClick={() => {
                            setLeaving(m);
                            setHandTo(active.find((a) => a.id !== m.id)?.id ?? '');
                          }}
                        >
                          Deactivate
                        </Button>
                      ) : (
                        <Button size="sm" onClick={() => void run(() => api(`/team/members/${m.id}`, { method: 'PUT', body: { status: 'active' } }), `${m.name} can sign in again.`)}>
                          Reactivate
                        </Button>
                      ))}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {leaving && (
        <section role="dialog" aria-labelledby="leave-h" className="rounded-lg border border-danger-line bg-danger-faint p-4">
          <h2 id="leave-h" className="text-md font-semibold text-danger-strong">
            Deactivate {leaving.name}?
          </h2>
          <p className="mt-1 text-base text-ink-700">
            They are signed out at once and their seat is freed. Their records stay. Hand their open tasks, leads and deals to:
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <select aria-label="Hand work to" className={field} value={handTo} onChange={(e) => setHandTo(e.target.value)}>
              <option value="">Keep them as owner</option>
              {active
                .filter((a) => a.id !== leaving.id)
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
            </select>
            <Button
              variant="primary"
              onClick={() => {
                const who = leaving;
                setLeaving(null);
                void run(
                  () => api(`/team/members/${who.id}`, { method: 'PUT', body: { status: 'deactivated', reassign_to: handTo || undefined } }),
                  `${who.name} was deactivated.`,
                );
              }}
            >
              Deactivate
            </Button>
            <Button onClick={() => setLeaving(null)}>Cancel</Button>
          </div>
        </section>
      )}

      {admin && team.invites.length > 0 && (
        <section className="rounded-lg border border-line bg-surface p-4" aria-labelledby="pending-h">
          <h2 id="pending-h" className="mb-2 text-md font-semibold">
            Waiting to join
          </h2>
          <ul className="divide-y divide-line">
            {team.invites.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-base">
                <span>
                  {i.email} <span className="text-ink-500">· {i.role} · expires {formatDate(i.expires_at)}</span>
                </span>
                <span className="flex gap-2">
                  <Button size="sm" onClick={() => void run(async () => {
                    const r = await api<{ token: string; invite: Invite }>('/team/invites', { method: 'POST', body: { email: i.email, role: i.role } });
                    setLink({ email: i.email, url: `${window.location.origin}/join?token=${r.token}` });
                    setCopied(false);
                  })}>
                    New link
                  </Button>
                  <Button size="sm" onClick={() => void run(() => api(`/team/invites/${i.id}`, { method: 'DELETE' }), `Invite for ${i.email} cancelled.`)}>
                    Cancel invite
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
