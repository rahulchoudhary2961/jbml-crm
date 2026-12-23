import type { Metadata } from 'next';
import { Suspense } from 'react';
import { RequireView } from '@/components/crm/RequireView';
import { LeadsView } from './leads-view';

export const metadata: Metadata = { title: 'Leads · [Your Brand]' };

export default function LeadsPage() {
  // LeadsView reads ?open= with useSearchParams, which needs a Suspense boundary.
  return (
    <Suspense fallback={<p role="status" className="text-ink-500">Loading…</p>}>
      <RequireView any={['lead']} what="leads">
        <LeadsView />
      </RequireView>
    </Suspense>
  );
}
