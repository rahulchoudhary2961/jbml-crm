import type { Metadata } from 'next';
import { AnalyticsShell } from './analytics-shell';

export const metadata: Metadata = { title: 'Analytics · [Your Brand]' };

export default function AnalyticsPage() {
  return <AnalyticsShell />;
}
