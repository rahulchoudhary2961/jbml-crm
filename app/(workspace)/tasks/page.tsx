import type { Metadata } from 'next';
import { TasksView } from './tasks-view';

export const metadata: Metadata = { title: 'My tasks · [Your Brand]' };

export default function TasksPage() {
  return <TasksView />;
}
