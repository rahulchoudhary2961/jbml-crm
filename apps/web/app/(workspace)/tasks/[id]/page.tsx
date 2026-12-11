import type { Metadata } from 'next';
import { TaskPage } from './task-page';

export const metadata: Metadata = { title: 'Task · [Your Brand]' };

export default async function TaskRoute({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <TaskPage id={id} />;
}
