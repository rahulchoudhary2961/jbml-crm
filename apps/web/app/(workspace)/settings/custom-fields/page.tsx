import type { Metadata } from 'next';
import { Suspense } from 'react';
import { FieldsViewFromUrl } from './fields-view';

export const metadata: Metadata = { title: 'Custom fields · [Your Brand]' };

export default function CustomFieldsPage() {
  // ?entity= opens one kind of record (a record type from its settings, CRM-47); reading it needs a Suspense boundary.
  return (
    <Suspense fallback={<p role="status" className="text-ink-500">Loading the fields…</p>}>
      <FieldsViewFromUrl />
    </Suspense>
  );
}
