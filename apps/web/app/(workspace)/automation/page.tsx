import type { Metadata } from 'next';
import { Suspense } from 'react';
import { AutomationView } from './automation-view';

export const metadata: Metadata = { title: 'Automation · [Your Brand]' };

export default function AutomationPage() {
  return (
    <Suspense>
      <AutomationView />
    </Suspense>
  );
}
