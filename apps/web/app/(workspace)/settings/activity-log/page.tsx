import type { Metadata } from 'next';
import { ActivityLogView } from './activity-log-view';

export const metadata: Metadata = { title: 'Activity log · [Your Brand]' };

export default function ActivityLogPage() {
  return <ActivityLogView />;
}
