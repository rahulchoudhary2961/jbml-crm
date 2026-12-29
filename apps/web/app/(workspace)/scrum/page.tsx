import type { Metadata } from 'next';
import { Suspense } from 'react';
import { ScrumView } from './scrum-view';

export const metadata: Metadata = { title: 'Scrum · [Your Brand]' };

export default function ScrumPage() {
  // ScrumView reads ?project= with useSearchParams, which needs a Suspense boundary.
  return (
    <Suspense fallback={<p role="status" className="text-ink-500">Loading sprints…</p>}>
      <ScrumView />
    </Suspense>
  );
}
