import type { Metadata } from 'next';
import { TaskAccessView } from './access-view';

export const metadata: Metadata = { title: 'Access permissions · Tasks · [Your Brand]' };

export default function Page() {
  return <TaskAccessView />;
}
