import type { Metadata } from 'next';
import { Suspense } from 'react';
import { BoardView } from './board-view';

export const metadata: Metadata = { title: 'Kanban board · [Your Brand]' };

export default function BoardPage() {
  // BoardView reads ?project= with useSearchParams, which needs a Suspense boundary.
  return (
    <Suspense fallback={<p role="status" className="text-ink-500">Loading board…</p>}>
      <BoardView />
    </Suspense>
  );
}
