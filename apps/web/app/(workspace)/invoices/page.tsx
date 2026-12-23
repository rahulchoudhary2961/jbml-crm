import type { Metadata } from 'next';
import { Suspense } from 'react';
import { RequireView } from '@/components/crm/RequireView';
import { InvoicesView } from './invoices-view';

export const metadata: Metadata = { title: 'Quotes & invoices · [Your Brand]' };

export default function InvoicesPage() {
  // InvoicesView reads ?new= and ?open= with useSearchParams, which needs a Suspense boundary.
  return (
    <Suspense fallback={<p role="status" className="text-ink-500">Loading…</p>}>
      <RequireView any={['invoice', 'quote']} what="quotes or invoices">
        <InvoicesView />
      </RequireView>
    </Suspense>
  );
}
