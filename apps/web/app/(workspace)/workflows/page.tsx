import type { Metadata } from 'next';
import { Suspense } from 'react';
import { RequireView } from '@/components/crm/RequireView';
import { WorkflowsView } from './workflows-view';

export const metadata: Metadata = { title: 'Workflows · [Your Brand]' };

export default function WorkflowsPage() {
  return (
    <Suspense>
      <RequireView any={['lead', 'deal', 'contact', 'company', 'quote', 'invoice']} what="workflows">
        <WorkflowsView />
      </RequireView>
    </Suspense>
  );
}
