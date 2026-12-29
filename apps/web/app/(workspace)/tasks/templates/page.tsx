import type { Metadata } from 'next';
import { Suspense } from 'react';
import { TemplatesView } from './templates-view';

export const metadata: Metadata = { title: 'Task templates · [Your Brand]' };

export default function Page() {
  // TemplatesView reads the address with useSearchParams, which needs a Suspense boundary.
  return (
    <Suspense fallback={<p role="status" className="text-ink-500">Loading…</p>}>
      <TemplatesView />
    </Suspense>
  );
}
