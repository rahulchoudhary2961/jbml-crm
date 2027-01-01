'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { ErrorState, StateBox } from '@/app/(workspace)/tasks/task-ui';
import { Button, confirmAction } from '@/components/ui';
import { fileSize } from '@/lib/activities';
import { apiFile, apiUpload, saveBlob } from '@/lib/documents';
import { MAX_FILE_BYTES } from '@/lib/task-form';
import { api, formatDate, personById, type Person, type ProjectDetail } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';

interface ProjectFile { id: string; task_id: string | null; task_number: number | null; task_title: string | null; name: string; type: string; size: number; added_by: string; added_at: string; may_delete: boolean }

/** The files kept with the project, and those of its tasks (TSK-01, TSK-18). */
export function ProjectFiles({ project, people }: { project: ProjectDetail; people: Person[] }) {
  const id = project.id;
  const [files, setFiles] = useState<ProjectFile[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const [busy, once] = useOnce();
  const load = useCallback(() => api<{ files: ProjectFile[] }>(`/projects/${id}/files`).then((d) => { setFiles(d.files); setError(null); }).catch(setError), [id]);
  useEffect(() => { void load(); }, [load]);
  const add = (chosen: File[]) => once(async () => {
    const problems: string[] = [];
    for (const f of chosen) {
      if (!f.size) { problems.push(`${f.name} is empty.`); continue; }
      if (f.size > MAX_FILE_BYTES) { problems.push(`${f.name} is over 5 MB.`); continue; }
      await apiUpload(`/projects/${id}/files?${new URLSearchParams({ name: f.name, type: f.type || 'application/octet-stream' })}`, f, 'POST').catch((e) => problems.push(`${f.name}: ${e instanceof Error ? e.message : 'it could not be saved'}`));
    }
    setNotice(problems.join(' '));
    await load();
  });
  const read = (f: ProjectFile) => apiFile(f.task_id ? `/tasks/${f.task_id}/files/${f.id}` : `/projects/${id}/files/${f.id}`).then((b) => { saveBlob(b, f.name); setNotice(''); }).catch((e) => setNotice(e instanceof Error ? e.message : 'Could not open the file'));
  const remove = async (f: ProjectFile) => {
    if (!(await confirmAction(`Delete “${f.name}”?`))) return;
    await api(`/projects/${id}/files/${f.id}`, { method: 'DELETE' }).then(() => setNotice('')).catch((e) => setNotice(e instanceof Error ? e.message : 'Could not delete the file'));
    await load();
  };
  if (error && !files) return <ErrorState error={error} what="files" onRetry={() => void load()} />;
  if (!files) return <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">Loading files…</div>;
  const button = project.can.files_add && !project.archived_at && (
    <label className="inline-flex h-9 cursor-pointer items-center rounded-md bg-ink px-3 text-base font-medium text-white focus-within:ring">{busy ? 'Adding…' : 'Add files'}<input type="file" multiple disabled={busy} className="sr-only" onChange={(e) => { void add([...(e.target.files ?? [])]); e.target.value = ''; }} /></label>
  );
  return (
    <div className="flex flex-col gap-3" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { if (button && e.dataTransfer.files.length) { e.preventDefault(); void add([...e.dataTransfer.files]); } }}>
      {files.length > 0 && button && <div>{button}</div>}
      {notice && <p role="alert" className="text-base text-danger-text">{notice}</p>}
      {!files.length ? <StateBox title="No files yet" action={button || undefined}>Files you add here, and files added to the tasks of this project, are gathered in this list. Each can be up to 5 MB.</StateBox> : (
        <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
          {files.map((f) => (
            <li key={f.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-base">
              <span className="min-w-0">
                <button type="button" className="break-all text-left font-medium hover:underline" onClick={() => void read(f)}>{f.name}</button>
                <span className="block text-sm text-ink-500">{f.task_id ? <>On <Link href={`/tasks/${f.task_id}`} className="text-primary hover:underline">#{f.task_number} {f.task_title}</Link></> : 'In the project'}</span>
              </span>
              <span className="flex items-center gap-3 text-sm text-ink-500">{fileSize(f.size)} · {personById(people, f.added_by)?.name ?? 'Someone'}, {formatDate(f.added_at)}{f.may_delete && <Button size="sm" aria-label={`Delete ${f.name}`} onClick={() => void remove(f)}>Delete</Button>}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
