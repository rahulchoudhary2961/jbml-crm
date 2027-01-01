'use client';

import { useEffect, useState } from 'react';
import { Paperclip, X } from 'lucide-react';
import { Button, fieldClass, Labeled, Modal } from '@/components/ui';
import { fileSize } from '@/lib/activities';
import { apiFile, apiUpload, saveBlob } from '@/lib/documents';
import { draftOfTemplate, emptyDraft, templateBody } from '@/lib/task-form';
import { api, type Person, type Project, type TaskTemplate, type TemplateAccess, type TemplateFile } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
import { newRepeat, RepeatFields } from './RepeatFields';
import { TaskFields, Tick } from './TaskFields';
import { TemplateAccessDialog } from './TemplateAccess';

/** A new template, or an open one (TSK-07). `parent` makes it a subtask template of that main one. */
export function TemplateDialog({ template, parent, recurring, all, people, me, projects, workday, onClose, onSaved, onSub }: {
  template: TaskTemplate | null; parent?: TaskTemplate | null; recurring: boolean; all: TaskTemplate[]; people: Person[]; me: string; projects: Project[]; workday?: string;
  onClose: () => void; onSaved: (recurring: boolean) => void; onSub?: (main: TaskTemplate) => void;
}) {
  const [draft, setDraft] = useState(() => (template ? draftOfTemplate(template.title, template.data) : emptyDraft({ responsible_id: recurring ? me : '', project_id: (parent?.data.project_id as string) ?? '' })));
  const [repeat, setRepeat] = useState(template ? template.repeat : recurring ? newRepeat(workday) : null);
  const [forNew, setForNew] = useState(!!template?.for_new_users);
  const [main, setMain] = useState(template?.parent_id ?? parent?.id ?? '');
  const [access, setAccess] = useState<TemplateAccess[] | null>(template || parent ? null : []);
  const [had, setHad] = useState<TemplateFile[]>([]);
  const [gone, setGone] = useState<string[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [granting, setGranting] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, once] = useOnce();
  const id = template?.id;
  const from = parent?.id;
  useEffect(() => {
    if (id) api<{ files: TemplateFile[]; access?: TemplateAccess[] }>(`/task-templates/${id}`).then((t) => { setHad(t.files); setAccess(t.access ?? null); }).catch((e) => setError(e instanceof Error ? e.message : 'The files and access could not be loaded'));
    // Whoever may use the main template may use this one with it, unless it is changed here.
    else if (from) api<{ access?: TemplateAccess[] }>(`/task-templates/${from}`).then((t) => setAccess(t.access ?? [])).catch((e) => setError(e instanceof Error ? e.message : 'The access of the main template could not be loaded'));
  }, [id, from]);

  const save = async () => {
    setError('');
    // An unchanged schedule is not sent, so the next date stays as it is.
    const same = !!template && JSON.stringify(repeat) === JSON.stringify(template.repeat);
    let at = template?.id ?? saved;
    try {
      const body = { title: draft.title, data: templateBody(draft), parent_id: main || null, ...(access ? { access } : {}), ...(same ? {} : { repeat }), ...(template ? {} : { for_new_users: forNew }) };
      const t = await api<TaskTemplate>(at ? `/task-templates/${at}` : '/task-templates', { method: at ? 'PUT' : 'POST', body });
      at = t.id;
      // If a file is refused, saving again goes on from here instead of making a second template.
      setSaved(at);
      for (const f of gone) { await api(`/task-templates/${at}/files/${f}`, { method: 'DELETE' }); setGone((g) => g.filter((x) => x !== f)); setHad((h) => h.filter((x) => x.id !== f)); }
      for (const f of files) { await apiUpload(`/task-templates/${at}/files?${new URLSearchParams({ name: f.name, type: f.type || 'application/octet-stream' })}`, f, 'POST'); setFiles((l) => l.filter((x) => x !== f)); }
      onSaved(!!repeat);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the template');
    }
  };
  // Not itself, and nothing that is under it.
  const under = (t: TaskTemplate): boolean => t.id === id || (!!t.parent_id && all.some((x) => x.id === t.parent_id && under(x)));
  const mains = all.filter((t) => t.can_edit && !t.for_new_users && !under(t));
  return (
    <Modal title={template ? 'Edit template' : parent ? `New subtask template of “${parent.title}”` : recurring ? 'New recurring task' : 'New template'} onClose={onClose} wide>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void once(save); }}>
        {!template && !parent && <Tick checked={forNew} disabled={!!repeat} onChange={(on) => { setForNew(on); if (on) setMain(''); }} hint="A task is made for everyone who joins the company, with that person as the assignee. This can only be chosen now, not later.">Assign this task to all new employees</Tick>}
        {template?.for_new_users && <p className="rounded-md border border-info-line bg-info-faint p-3 text-base text-info-strong">Every new employee gets a task from this template.</p>}
        <TaskFields draft={draft} onChange={setDraft} mode="template" people={people} me={me} projects={projects} files={files} onFiles={setFiles} forNew={forNew} />
        {had.filter((f) => !gone.includes(f.id)).map((f) => (
          <span key={f.id} className="flex items-center gap-2 text-base">
            <Paperclip size={14} aria-hidden /><button type="button" className="min-w-0 truncate text-primary hover:underline" onClick={() => void apiFile(`/task-templates/${id}/files/${f.id}`).then((b) => saveBlob(b, f.name)).catch((e) => setError(e instanceof Error ? e.message : 'The file could not be opened'))}>{f.name}</button>
            <span className="text-sm text-ink-500">{fileSize(f.size)}</span>
            <button type="button" aria-label={`Remove ${f.name}`} className="inline-flex h-7 w-7 items-center justify-center rounded text-ink-500 hover:bg-surface-muted" onClick={() => setGone([...gone, f.id])}><X size={14} aria-hidden /></button>
          </span>
        ))}
        {!forNew && (mains.length > 0 || main) && (
          <Labeled label="Subtask template of">
            <select className={fieldClass} value={main} onChange={(e) => setMain(e.target.value)}>
              <option value="">None: it is a main template</option>
              {main && !mains.some((t) => t.id === main) && <option value={main}>{all.find((t) => t.id === main)?.title ?? parent?.title ?? 'Another template'}</option>}
              {mains.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
            </select>
          </Labeled>
        )}
        {!forNew && <Tick checked={!!repeat} onChange={(on) => setRepeat(on ? newRepeat(workday) : null)}>Recurring task: make it again by itself</Tick>}
        {repeat && <RepeatFields value={repeat} onChange={setRepeat} />}
        {error && <p role="alert" className="text-sm text-danger-text">{saved && !template ? 'The template is saved, but: ' : ''}{error}</p>}
        <div className="sticky -bottom-4 -mb-4 flex flex-wrap justify-end gap-2 border-t border-line bg-surface py-3">
          <span className="mr-auto flex gap-2">
            {access && <Button variant="ghost" onClick={() => setGranting(true)}>Access permissions{access.length ? ` · ${access.length}` : ''}</Button>}
            {template && onSub && !template.for_new_users && <Button variant="ghost" onClick={() => onSub(template)}>Create subtask template</Button>}
          </span>
          <Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" loading={busy}>Save</Button>
        </div>
      </form>
      {granting && access && <TemplateAccessDialog title="Access permissions of this template" value={access} people={people} onClose={() => setGranting(false)} onDone={setAccess} />}
    </Modal>
  );
}
