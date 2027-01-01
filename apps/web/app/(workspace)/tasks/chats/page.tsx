import type { Metadata } from 'next';
import { Suspense } from 'react';
import { ChatsView } from './chats-view';

export const metadata: Metadata = { title: 'Task chats · [Your Brand]' };

export default function Page() {
  // ChatsView reads ?task= with useSearchParams, which needs a Suspense boundary.
  return (
    <Suspense fallback={<p role="status" className="text-ink-500">Loading…</p>}>
      <ChatsView />
    </Suspense>
  );
}
