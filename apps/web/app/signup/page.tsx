'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button, Input, Card } from '@/components/ui';

export default function SignUpPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [tenantName, setTenantName] = useState('');
  const [fullName, setFullName] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleSignUp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      const response = await fetch('/api/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, tenantName, fullName }),
      });

      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(Array.isArray(data.message) ? data.message.join(', ') : data.message || 'Sign up failed');
      }

      const data = await response.json();

      // Store token and tenant ID in localStorage (in production, use httpOnly cookies)
      localStorage.setItem('token', data.token);
      localStorage.setItem('tenantId', data.tenantId);
      localStorage.setItem('userId', data.id);

      // Redirect to leads page
      router.push('/leads');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign up failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-surface">
      <Card className="w-full max-w-md p-6">
        <div className="mb-6">
          <h1 className="text-2xl font-semibold text-ink">Create your account</h1>
          <p className="text-sm text-ink-500 mt-1">Sign up to get started with [Your Brand]</p>
        </div>

        <form onSubmit={handleSignUp} className="space-y-4">
          <div>
            <Input
              label="Your name"
              id="fullName"
              type="text"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Priya Sharma"
              autoComplete="name"
              required
            />
          </div>

          <div>
            <Input
              label="Company name"
              id="tenantName"
              type="text"
              value={tenantName}
              onChange={(e) => setTenantName(e.target.value)}
              placeholder="Acme Corp"
              required
            />
          </div>

          <div>
            <Input
              label="Email"
              id="email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              required
            />
          </div>

          <div>
            <Input
              label="Password"
              id="password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              minLength={8}
              autoComplete="new-password"
              required
            />
            <p className="text-xs text-ink-500 mt-1">At least 8 characters</p>
          </div>

          {error && (
            <div className="p-3 bg-danger-faint border border-danger-line rounded text-sm text-danger-strong">
              {error}
            </div>
          )}

          <Button
            type="submit"
            variant="primary"
            className="w-full"
            disabled={loading}
          >
            {loading ? 'Creating account...' : 'Sign up'}
          </Button>
        </form>

        <p className="text-sm text-ink-500 text-center mt-4">
          Already have an account?{' '}
          <a href="/signin" className="text-primary hover:underline font-medium">
            Sign in
          </a>
        </p>
      </Card>
    </div>
  );
}
