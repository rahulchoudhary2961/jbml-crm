import type { Metadata } from 'next';
import { Suspense } from 'react';
import { MessengerView } from './messenger-view';

export const metadata: Metadata = { title: 'Messenger · [Your Brand]' };

export default function MessengerPage() {
  // MessengerView reads ?chat= with useSearchParams, which needs a Suspense boundary.
  return (
    <Suspense fallback={<p role="status" className="text-ink-500">Loading…</p>}>
      <MessengerView />
    </Suspense>
  );
}
