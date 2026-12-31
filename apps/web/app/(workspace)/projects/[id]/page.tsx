import type { Metadata } from 'next';
import { Suspense } from 'react';
import { ProjectPage } from './project-page';

export const metadata: Metadata = { title: 'Project · [Your Brand]' };

async function Project({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ProjectPage key={id} id={id} />;
}

export default function Page({ params }: { params: Promise<{ id: string }> }) {
  // The id, and ?tab= in ProjectPage, are known only when the page is asked for.
  return (
    <Suspense fallback={<p role="status" className="text-ink-500">Loading project…</p>}>
      <Project params={params} />
    </Suspense>
  );
}
