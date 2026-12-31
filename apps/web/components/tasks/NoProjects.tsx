'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { StateBox } from '@/app/(workspace)/tasks/task-ui';
import { Button } from '@/components/ui';
import type { Person } from '@/lib/tasks';
import { ProjectForm } from './ProjectForm';

/** First use of a project screen: the company has no project this person can find. */
export function NoProjects({ title, path, people, me, children }: { title: string; path: string; people: Person[]; me: string; children: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <h1 className="text-3xl font-semibold">{title}</h1>
      <StateBox title="No projects yet" action={<Button variant="primary" onClick={() => setOpen(true)}>Create a project</Button>}>{children}</StateBox>
      {open && <ProjectForm people={people} me={me} onClose={() => setOpen(false)} onSaved={(p) => router.push(`${path}?project=${p.id}`)} />}
    </div>
  );
}
