import type { Metadata } from 'next';
import { Suspense } from 'react';
import { ProjectPage } from './project-page';

export const metadata: Metadata = { title: 'Project · [Your Brand]' };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // ProjectPage reads ?tab= with useSearchParams, which needs a Suspense boundary.
  return (
    <Suspense fallback={<p role="status" className="text-ink-500">Loading project…</p>}>
      <ProjectPage key={id} id={id} />
    </Suspense>
  );
}
