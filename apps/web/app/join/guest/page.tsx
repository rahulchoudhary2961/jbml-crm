import type { Metadata } from 'next';
import { Suspense } from 'react';
import { GuestJoinView } from './guest-join-view';

export const metadata: Metadata = { title: 'Join a project · [Your Brand]' };

export default function GuestJoinPage() {
  // GuestJoinView reads ?token= with useSearchParams, which needs a Suspense boundary.
  return (
    <Suspense fallback={<p role="status">Checking your invitation…</p>}>
      <GuestJoinView />
    </Suspense>
  );
}
