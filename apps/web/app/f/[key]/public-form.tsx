'use client';

import { useCallback, useEffect, useState } from 'react';
import { WebFormView } from '@/components/forms/WebFormView';
import type { PublicInfo } from '@/lib/web-forms';

type State = { kind: 'loading' } | { kind: 'ready'; info: PublicInfo } | { kind: 'closed' } | { kind: 'gone' } | { kind: 'error' };

/** The public page of a web form (CRM-01). Anyone with the link can send an answer; what it creates is set in Settings → Web forms. */
export function PublicForm({ formKey }: { formKey: string }) {
  const [state, setState] = useState<State>({ kind: 'loading' });
  // The secret of a personal link. It goes to our server in a header; an old or unknown one simply gives the plain form.
  const [personal] = useState(() => (typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('personal')));
  const load = useCallback(() => {
    setState({ kind: 'loading' });
    fetch(`/api/public/forms/${encodeURIComponent(formKey)}`, { cache: 'no-store', headers: personal ? { 'X-Form-Personal': personal.slice(0, 100) } : {} })
      .then(async (r) => {
        if (r.status === 410) return setState({ kind: 'closed' });
        if (r.status === 404) return setState({ kind: 'gone' });
        if (!r.ok) throw new Error();
        const info: PublicInfo = await r.json();
        // Google's scripts can read the page's address, so the secret leaves it before any of them load.
        if (personal && (info.analytics_id || info.recaptcha_site_key)) {
          const u = new URL(window.location.href);
          u.searchParams.delete('personal');
          window.history.replaceState(window.history.state, '', u);
        }
        setState({ kind: 'ready', info });
      })
      .catch(() => setState({ kind: 'error' }));
  }, [formKey, personal]);
  useEffect(() => {
    load();
  }, [load]);

  if (state.kind === 'ready') return <WebFormView info={state.info} formKey={formKey} personal={state.info.personal ? personal : null} />;
  return (
    <div className="flex min-h-screen items-center justify-center bg-surface-subtle p-4">
      <div className="w-full max-w-md rounded-lg border border-line bg-surface p-6">
        {state.kind === 'loading' ? (
          <div role="status" aria-label="Loading" className="flex flex-col gap-3">
            <div className="h-6 w-2/3 animate-pulse rounded bg-surface-muted" />
            <div className="h-9 animate-pulse rounded bg-surface-muted" />
            <div className="h-9 animate-pulse rounded bg-surface-muted" />
            <div className="h-9 animate-pulse rounded bg-surface-muted" />
          </div>
        ) : state.kind === 'closed' ? (
          <div role="alert">
            <h1 className="text-xl font-semibold">This form is closed</h1>
            <p className="mt-1 text-base text-ink-500">It is not taking answers now. Please contact the company another way.</p>
          </div>
        ) : state.kind === 'gone' ? (
          <p role="alert" className="text-base text-ink-700">This form is not available any more.</p>
        ) : (
          <div role="alert" className="flex flex-col gap-2">
            <p className="text-base text-ink-700">We could not load this form.</p>
            <button type="button" className="h-9 self-start rounded-md border border-line px-4 text-base" onClick={load}>Try again</button>
          </div>
        )}
      </div>
    </div>
  );
}
