'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Download, ExternalLink } from 'lucide-react';
import { cn } from '@/components/ui/cn';

interface Shared {
  name: string;
  company: string;
  has_logo: boolean;
}
type State = { kind: 'loading' } | { kind: 'ready'; doc: Shared } | { kind: 'gone' } | { kind: 'busy' } | { kind: 'error' };

const WIDE = '(min-width: 768px)';
const onWidth = (changed: () => void) => {
  const m = window.matchMedia(WIDE);
  m.addEventListener('change', changed);
  return () => m.removeEventListener('change', changed);
};
/** Whether the document can be read inside the page: there is room for it, and the browser can. Phones mostly cannot, or show only its first page. */
const canShow = () => window.matchMedia(WIDE).matches && navigator.pdfViewerEnabled !== false;

const LINK = 'inline-flex items-center justify-center gap-2 rounded-md border font-medium transition-colors focus-visible:outline-none focus-visible:ring focus-visible:ring-offset-2';

/**
 * The page of a shared document (CRM-40), for a customer who is not signed in: whose document it is, its name, the document itself, and
 * two buttons that work on every phone. It knows nothing else, and cannot tell.
 */
export function SharedDocument({ token }: { token: string }) {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [logo, setLogo] = useState(true);
  const show = useSyncExternalStore(onWidth, canShow, () => false);
  const asked = useRef('');
  const base = `/api/public/documents/${encodeURIComponent(token)}`;

  const load = useCallback(() => {
    setState({ kind: 'loading' });
    fetch(`${base}/page`)
      .then(async (r) => {
        if (r.status === 404) return setState({ kind: 'gone' });
        if (r.status === 429) return setState({ kind: 'busy' });
        if (!r.ok) throw new Error();
        const doc = (await r.json()) as Shared;
        document.title = `${doc.name} · ${doc.company}`;
        setState({ kind: 'ready', doc });
      })
      .catch(() => setState({ kind: 'error' }));
  }, [base]);
  useEffect(() => {
    // Once for each address: opening the page is what tells the sender that the document was seen.
    if (asked.current === base) return;
    asked.current = base;
    load();
  }, [base, load]);

  if (state.kind !== 'ready') {
    return (
      <Middle>
        {state.kind === 'loading' ? (
          <div role="status" aria-label="Loading the document" className="flex w-full flex-col items-center gap-4">
            <div className="h-4 w-1/2 animate-pulse rounded bg-surface-muted" />
            <div className="h-6 w-3/4 animate-pulse rounded bg-surface-muted" />
            <div className="h-12 w-full animate-pulse rounded-md bg-surface-muted" />
            <div className="h-12 w-full animate-pulse rounded-md bg-surface-muted" />
          </div>
        ) : state.kind === 'gone' ? (
          <div role="alert" className="flex flex-col gap-2">
            <h1 className="text-3xl font-semibold">This link is not available</h1>
            <p className="text-md text-ink-500">It may have been turned off, or part of the address may be missing. Please ask whoever sent it to you for a new link.</p>
          </div>
        ) : (
          <div role="alert" className="flex flex-col items-center gap-2">
            <h1 className="text-3xl font-semibold">We could not load this document</h1>
            <p className="text-md text-ink-500">
              {state.kind === 'busy' ? 'Too many documents were opened from your network just now. Please wait a minute, then try again.' : 'Please check your internet connection, then try again.'}
            </p>
            <button type="button" className={cn(LINK, 'mt-2 h-12 w-full border-line bg-surface px-6 text-md hover:bg-surface-subtle')} onClick={load}>
              Try again
            </button>
          </div>
        )}
      </Middle>
    );
  }

  const { doc } = state;
  // The visit is counted already, so what the page itself asks for is marked as part of it.
  const pdf = `${base}?page=1`;
  const image = doc.has_logo && logo && <img src={`${base}/logo`} alt="" onError={() => setLogo(false)} className={cn('w-auto object-contain', show ? 'max-h-10 max-w-40' : 'max-h-16 max-w-56')} />;
  const buttons = (size: string) => (
    <>
      <a href={pdf} target="_blank" rel="noopener noreferrer" className={cn(LINK, size, 'border-ink bg-ink text-white hover:bg-ink-800')}>
        <ExternalLink size={18} aria-hidden="true" />
        Open
      </a>
      <a href={`${pdf}&download=1`} className={cn(LINK, size, 'border-line bg-surface text-ink hover:bg-surface-subtle')}>
        <Download size={18} aria-hidden="true" />
        Download
      </a>
    </>
  );

  if (!show) {
    return (
      <Middle>
        {image}
        <div className="flex w-full flex-col gap-1">
          <p className="break-words text-md text-ink-500">{doc.company}</p>
          <h1 className="break-words text-3xl font-semibold">{doc.name}</h1>
        </div>
        <div className="flex w-full flex-col gap-3">{buttons('h-12 w-full px-6 text-md')}</div>
      </Middle>
    );
  }
  return (
    <div className="flex h-screen flex-col bg-surface-subtle">
      <header className="flex items-center gap-4 border-b border-line bg-surface px-6 py-3">
        {image}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm text-ink-500">{doc.company}</p>
          <h1 className="truncate text-2xl font-semibold" title={doc.name}>{doc.name}</h1>
        </div>
        <div className="flex shrink-0 gap-2">{buttons('h-11 px-5 text-md')}</div>
      </header>
      <main className="flex min-h-0 flex-1">
        <iframe src={`${pdf}#view=FitH`} title={doc.name} className="h-full w-full border-0" />
      </main>
    </div>
  );
}

function Middle({ children }: { children: ReactNode }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-surface-subtle p-4">
      <div className="flex w-full max-w-md flex-col items-center gap-5 rounded-lg border border-line bg-surface p-6 text-center">{children}</div>
    </main>
  );
}
