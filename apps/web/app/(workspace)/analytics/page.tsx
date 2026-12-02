import type { Metadata } from 'next';
import { AnalyticsView } from './analytics-view';

export const metadata: Metadata = { title: 'Analytics · [Your Brand]' };

export default function AnalyticsPage() {
  return <AnalyticsView />;
}
