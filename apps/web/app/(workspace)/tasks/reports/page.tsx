import type { Metadata } from 'next';
import { ReportsView } from './reports-view';

export const metadata: Metadata = { title: 'Task reports · [Your Brand]' };

export default function Page() {
  return <ReportsView />;
}
