import type { Metadata } from 'next';
import { Suspense } from 'react';
import { TaskAutomationView } from './automation-view';

export const metadata: Metadata = { title: 'Automation · Tasks · [Your Brand]' };

export default function Page() {
  return <Suspense><TaskAutomationView /></Suspense>;
}
