'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Button, Card, Input } from '@/components/ui';
import { saveSession } from '@/lib/api';

interface Invite {
  email: string;
  company: string;
  invited_by: string;
  role: string;
  user_exists: boolean;
  status: 'open' | 'accepted' | 'expired' | 'revoked';
}

/** Accept an invite link (ADM-01): new people create an account, existing ones confirm their password. */
export function JoinView() {
  const router = useRouter();
  const token = useSearchParams().get('token') ?? '';
  const [invite, setInvite] = useState<Invite | null>(null);
  const [loadError, setLoadError] = useState('');
  const [fullName, setFullName] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!token) return;
    fetch(`/api/auth/invites/${encodeURIComponent(token)}`)
      .then(async (r) => {
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(data.message || 'This invite link is not valid');
        setInvite(data);
      })
      .catch((e: Error) => setLoadError(e.message));
  }, [token]);

  const accept = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      const r = await fetch(`/api/auth/invites/${encodeURIComponent(token)}/accept`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fullName, password }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.message === 'Invalid credentials' ? 'Wrong password for this account' : data.message || 'Could not join');
      saveSession(data);
      router.push('/tasks');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not join');
    } finally {
      setSaving(false);
    }
  };

  const problem = !token
    ? 'This page needs the full invite link. Open the link you were sent.'
    : loadError ||
      (invite && invite.status !== 'open'
        ? invite.status === 'expired'
          ? 'This invite link has expired. Ask for a new one.'
          : 'This invite link was already used or cancelled. Ask for a new one, or sign in if you already joined.'
        : '');

  return (
    <div className="flex min-h-screen items-center justify-center bg-surface-subtle p-4">
      <Card className="w-full max-w-md p-6">
        {problem ? (
          <div role="alert" className="flex flex-col gap-3">
            <h1 className="text-2xl font-semibold">Can&apos;t use this invite</h1>
            <p className="text-base text-ink-700">{problem}</p>
            <Link href="/signin" className="text-primary hover:underline">
              Go to sign in
            </Link>
          </div>
        ) : !invite ? (
          <p role="status" className="text-ink-500">
            Checking your invite…
          </p>
        ) : (
          <form onSubmit={accept} className="flex flex-col gap-4">
            <div>
              <h1 className="text-2xl font-semibold">Join {invite.company}</h1>
              <p className="mt-1 text-sm text-ink-500">
                {invite.invited_by} invited {invite.email} as {invite.role === 'admin' ? 'an admin' : 'a member'}.
              </p>
            </div>
            {invite.user_exists ? (
              <p className="text-base text-ink-700">You already have an account. Enter its password to add this company to it.</p>
            ) : (
              <Input label="Your name" id="fullName" value={fullName} onChange={(e) => setFullName(e.target.value)} autoComplete="name" required />
            )}
            <div>
              <Input
                label={invite.user_exists ? 'Password' : 'Choose a password'}
                id="password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete={invite.user_exists ? 'current-password' : 'new-password'}
                minLength={invite.user_exists ? undefined : 8}
                required
              />
              {!invite.user_exists && <p className="mt-1 text-xs text-ink-500">At least 8 characters</p>}
            </div>
            {error && (
              <p role="alert" className="rounded border border-danger-line bg-danger-faint p-3 text-sm text-danger-strong">
                {error}
              </p>
            )}
            <Button type="submit" variant="primary" disabled={saving}>
              {saving ? 'Joining…' : `Join ${invite.company}`}
            </Button>
          </form>
        )}
      </Card>
    </div>
  );
}
