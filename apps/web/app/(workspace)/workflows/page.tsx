import type { Metadata } from 'next';
import { Suspense } from 'react';
import { WorkflowsView } from './workflows-view';

export const metadata: Metadata = { title: 'Workflows · [Your Brand]' };

export default function WorkflowsPage() {
  return (
    <Suspense>
      <WorkflowsView />
    </Suspense>
  );
}
