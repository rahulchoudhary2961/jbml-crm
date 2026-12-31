import type { Metadata } from 'next';
import { TaskSettingsView } from './task-settings-view';

export const metadata: Metadata = { title: 'Task settings · [Your Brand]' };

export default function Page() {
  return <TaskSettingsView />;
}
