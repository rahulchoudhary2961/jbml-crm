'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Button, Card, Input } from '@/components/ui';
import { saveSession } from '@/lib/api';

interface Invite { method: 'link' | 'email' | 'phone'; email: string | null; company: string; project: string; invited_by: string | null; user_exists: boolean; status: 'open' | 'accepted' | 'expired' | 'revoked' | 'archived' }
const WHY: Record<Exclude<Invite['status'], 'open'>, string> = {
  expired: 'This invitation has expired. Ask for a new one.',
  accepted: 'This invitation was already used. Sign in if it was you, or ask for a new one.',
  revoked: 'This link no longer works. Ask for a new one.',
  archived: 'The project is archived. Ask the person who invited you.',
};

/** A guest accepts the invitation to a project (25990723, COL-10): with a new account, or the one they have. */
export function GuestJoinView() {
  const token = useSearchParams().get('token') ?? '';
  const [invite, setInvite] = useState<Invite | null>(null);
  const [loadError, setLoadError] = useState('');
  const [f, setF] = useState({ email: '', fullName: '', password: '' });
  const [hasAccount, setHasAccount] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const url = `/api/auth/guest-invites/${encodeURIComponent(token)}`;

  useEffect(() => {
    if (!token) return;
    fetch(url)
      .then(async (r) => {
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(data.message || 'This invitation is not valid');
        setInvite(data);
        if (data.user_exists) setHasAccount(true);
      })
      .catch((e: Error) => setLoadError(e.message === 'Failed to fetch' ? 'We could not reach the server. Check your internet connection and open the link again.' : e.message));
  }, [token, url]);

  const accept = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      const r = await fetch(`${url}/accept`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...f, email: invite?.email ?? f.email, has_account: hasAccount }) });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        if (/already have an account/i.test(data.message ?? '')) setHasAccount(true);
        throw new Error(data.message === 'Invalid credentials' ? 'Wrong email or password for this account' : data.message || 'Could not join');
      }
      saveSession(data);
      // A full page load, so nothing of an account signed in before stays on screen.
      window.location.replace(`/projects/${data.project_id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not join');
      setSaving(false);
    }
  };

  const problem = !token ? 'This page needs the full link. Open the link you were sent.' : loadError || (invite && invite.status !== 'open' ? WHY[invite.status] : '');
  return (
    <div className="flex min-h-screen items-center justify-center bg-surface-subtle p-4">
      <Card className="w-full max-w-md p-6">
        {problem ? (
          <div role="alert" className="flex flex-col gap-3">
            <h1 className="text-2xl font-semibold">Can&apos;t use this invitation</h1>
            <p className="text-base text-ink-700">{problem}</p>
            <Link href="/signin" className="text-primary hover:underline">Go to sign in</Link>
          </div>
        ) : !invite ? <p role="status" className="text-ink-500">Checking your invitation…</p> : (
          <form onSubmit={accept} className="flex flex-col gap-4">
            <div>
              <h1 className="break-words text-2xl font-semibold">Join “{invite.project}”</h1>
              <p className="mt-1 text-sm text-ink-500">{invite.invited_by ?? 'Someone'} of {invite.company} invited {invite.email ?? 'you'} as a guest. You can chat, work on tasks and join meetings of this project.</p>
            </div>
            {invite.email ? (hasAccount && <p className="text-base text-ink-700">You already have an account. Enter its password to open the project with it.</p>) : (
              <Input label="Your email" id="email" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} autoComplete="email" maxLength={320} required />
            )}
            {!hasAccount && <Input label="Your name" id="fullName" value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} autoComplete="name" maxLength={120} required />}
            <div>
              <Input label={hasAccount ? 'Password' : 'Choose a password'} id="password" type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete={hasAccount ? 'current-password' : 'new-password'} minLength={hasAccount ? undefined : 8} required />
              {!hasAccount && <p className="mt-1 text-xs text-ink-500">At least 8 characters</p>}
            </div>
            {error && <p role="alert" className="rounded border border-danger-line bg-danger-faint p-3 text-sm text-danger-strong">{error}</p>}
            <Button type="submit" variant="primary" disabled={saving}>{saving ? 'Joining…' : 'Join the project'}</Button>
            {!invite.user_exists && <button type="button" className="text-sm text-primary hover:underline" onClick={() => { setHasAccount(!hasAccount); setError(''); }}>{hasAccount ? 'I am new here' : 'I already have an account'}</button>}
          </form>
        )}
      </Card>
    </div>
  );
}
