import type { Metadata } from 'next';
import { Suspense } from 'react';
import TasksLoading from './loading';
import { TasksView } from './tasks-view';

export const metadata: Metadata = { title: 'My tasks · [Your Brand]' };

export default function TasksPage() {
  // TasksView reads the filters in the address with useSearchParams, which needs a Suspense boundary.
  return (
    <Suspense fallback={<TasksLoading />}>
      <TasksView />
    </Suspense>
  );
}
