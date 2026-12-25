import type { Metadata } from 'next';
import { HistoryView } from './history-view';

export const metadata: Metadata = { title: 'Change history · [Your Brand]' };

export default function ChangeHistoryPage() {
  return <HistoryView />;
}
