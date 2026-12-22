import type { Metadata } from 'next';
import { Suspense } from 'react';
import { InboxView } from './inbox-view';

export const metadata: Metadata = { title: 'Contact center · [Your Brand]' };

export default function ContactCenterPage() {
  return (
    <Suspense>
      <InboxView />
    </Suspense>
  );
}
