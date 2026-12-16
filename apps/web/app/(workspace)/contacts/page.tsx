import type { Metadata } from 'next';
import { Suspense } from 'react';
import { ContactsView } from './contacts-view';

export const metadata: Metadata = { title: 'Contacts · [Your Brand]' };

export default function ContactsPage() {
  // ContactsView reads ?open= with useSearchParams, which needs a Suspense boundary.
  return (
    <Suspense fallback={<p role="status" className="text-ink-500">Loading…</p>}>
      <ContactsView />
    </Suspense>
  );
}
