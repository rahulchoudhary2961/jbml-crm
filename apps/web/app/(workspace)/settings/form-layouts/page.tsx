import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LayoutsViewFromUrl } from './layouts-view';

export const metadata: Metadata = { title: 'Form layouts · [Your Brand]' };

export default function FormLayoutsPage() {
  // ?entity= opens one kind of record (a record type from its settings, CRM-47); reading it needs a Suspense boundary.
  return (
    <Suspense fallback={<p role="status" className="text-ink-500">Loading the layout…</p>}>
      <LayoutsViewFromUrl />
    </Suspense>
  );
}
