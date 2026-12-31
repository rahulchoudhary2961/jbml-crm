import type { Metadata } from 'next';
import { Suspense } from 'react';
import { GanttView } from './gantt-view';

export const metadata: Metadata = { title: 'Gantt · [Your Brand]' };

export default function GanttPage() {
  // GanttView reads ?project= with useSearchParams, which needs a Suspense boundary.
  return (
    <Suspense fallback={<p role="status" className="text-ink-500">Loading timeline…</p>}>
      <GanttView />
    </Suspense>
  );
}
