import type { Metadata } from 'next';
import { Suspense } from 'react';
import { JoinView } from './join-view';

export const metadata: Metadata = { title: 'Join your team · [Your Brand]' };

export default function JoinPage() {
  // JoinView reads ?token= with useSearchParams, which needs a Suspense boundary.
  return (
    <Suspense fallback={<p role="status">Checking your invite…</p>}>
      <JoinView />
    </Suspense>
  );
}
