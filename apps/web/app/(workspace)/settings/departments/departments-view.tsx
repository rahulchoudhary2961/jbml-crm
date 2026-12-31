'use client';

import { GripVertical } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { RowMenu } from '@/components/crm/RowMenu';
import { DepartmentImport } from '@/components/tasks/DepartmentImport';
import { PeoplePicker } from '@/components/tasks/PeoplePicker';
import { useTaskBasics } from '@/components/tasks/use-task-basics';
import { Button, confirmAction, fieldClass, Labeled, Modal } from '@/components/ui';
import { hasRight, useAccess } from '@/lib/access';
import { activePeople, api, personById, type Person } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
import { cn } from '@/components/ui/cn';
import { ErrorState, StateBox } from '../../tasks/task-ui';

interface Department { id: string; name: string; parent_id: string | null; head_id: string | null; member_ids: string[] }

/** A department and everything under it: it cannot be moved into any of these. */
function withBelow(all: Department[], id: string | undefined) {
  const below = new Set(id ? [id] : []);
  for (let grew = true; grew; ) {
    grew = false;
    for (const d of all) if (d.parent_id && below.has(d.parent_id) && !below.has(d.id)) { below.add(d.id); grew = true; }
  }
  return below;
}

/** Departments with their heads (ADM-07). Overdue tasks go up to the head, and the head sees the department's tasks. */
export function DepartmentsView() {
  const access = useAccess();
  const admin = !!access && access.role !== 'member';
  // Owners, admins and roles with the right (ADM-07). Nothing to press until that is known.
  const mayEdit = !!access && hasRight(access, 'departments_edit');
  const [list, setList] = useState<Department[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const [edit, setEdit] = useState<Department | 'new' | null>(null);
  const [importing, setImporting] = useState(false);
  const [dragged, setDragged] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const { people } = useTaskBasics();
  const load = useCallback(() => {
    api<{ departments: Department[] }>('/departments').then((d) => { setList(d.departments); setError(null); }).catch(setError);
  }, [setList]);
  useEffect(load, [load]);
  const remove = async (d: Department) => {
    if (!(await confirmAction(`Delete “${d.name}”? Departments under it move up; its people are left without a department.`))) return;
    api<{ departments: Department[] }>(`/departments/${d.id}`, { method: 'DELETE' }).then((r) => { setList(r.departments); setNotice(''); }).catch((e) => setNotice(e instanceof Error ? e.message : 'Could not delete the department'));
  };
  const moving = (list ?? []).find((d) => d.id === dragged);
  const refused = withBelow(list ?? [], moving?.id);
  const canDrop = (to: string | null) => !!moving && to !== moving.parent_id && !(to && refused.has(to));
  const endDrag = () => { setDragged(null); setOver(null); };
  /** Drag and drop (ADM-07): only the parent is sent, so the head and people stay. Edit → Under does the same from the keyboard. */
  const dropOn = (to: string | null) => ({
    onDragOver: (e: React.DragEvent) => { if (canDrop(to)) { e.preventDefault(); setOver(to ?? 'top'); } },
    onDragLeave: () => setOver(null),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      const id = moving?.id;
      const ok = canDrop(to);
      endDrag();
      if (!id || !ok) return;
      api<{ departments: Department[] }>(`/departments/${id}`, { method: 'PUT', body: { parent_id: to } }).then((r) => { setList(r.departments); setNotice(''); }).catch((err) => { setNotice(err instanceof Error ? err.message : 'Could not move the department'); load(); });
    },
  });
  const branch = (parent: string | null): React.ReactNode => {
    const here = (list ?? []).filter((d) => d.parent_id === parent);
    if (!here.length) return null;
    return (
      <ul className={parent ? 'ml-6 flex flex-col gap-2 border-l border-line pl-3' : 'flex flex-col gap-2'}>
        {here.map((d) => (
          <li key={d.id} className="flex flex-col gap-2">
            <div
              draggable={mayEdit}
              onDragStart={(e) => { e.dataTransfer.setData('text/plain', d.id); e.dataTransfer.effectAllowed = 'move'; setDragged(d.id); }}
              onDragEnd={endDrag}
              {...dropOn(d.id)}
              className={cn('flex items-center justify-between gap-2 rounded-lg border border-line bg-surface px-4 py-3', mayEdit && 'cursor-grab', over === d.id && 'ring')}
            >
              {mayEdit && <GripVertical size={14} aria-hidden className="shrink-0 text-ink-400" />}
              <div className="min-w-0 flex-1">
                <p className="break-words text-md font-semibold">{d.name}</p>
                <p className="text-sm text-ink-500">Head: {d.head_id ? personById(people, d.head_id)?.name ?? 'Someone' : 'none'} · {d.member_ids.filter((u) => u !== d.head_id).map((u) => personById(people, u)?.name ?? 'Someone').join(', ') || (d.member_ids.length ? 'nobody else in it yet' : 'nobody in it yet')}</p>
              </div>
              {mayEdit && <RowMenu name={d.name} actions={[{ label: 'Edit', onSelect: () => setEdit(d) }, { label: 'Delete', danger: true, onSelect: () => void remove(d) }]} />}
            </div>
            {branch(d.id)}
          </li>
        ))}
      </ul>
    );
  };
  const create = mayEdit && (
    <div className="flex flex-wrap gap-2">
      <Button onClick={() => setImporting(true)}>Import from Excel</Button>
      <Button variant="primary" onClick={() => setEdit('new')}>New department</Button>
    </div>
  );
  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div><Link href="/settings" className="text-sm text-primary hover:underline">← Settings</Link><h1 className="text-3xl font-semibold">Departments</h1><p className="text-base text-ink-500">Who works where, and who heads it. A task left overdue is reported to the head.</p></div>
        {create}
      </div>
      {access && !mayEdit && <p className="text-base text-ink-500">You do not have permission to change departments. Ask an owner or admin.</p>}
      {notice && <p role="alert" className="text-base text-danger-text">{notice}</p>}
      {error ? <ErrorState error={error} what="departments" onRetry={load} /> : !list ? <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">Loading departments…</div> : !list.length ? <StateBox title="No departments yet" action={create}>Add the first one, choose its head and its people, or import them from Excel.</StateBox> : branch(null)}
      {mayEdit && (list?.length ?? 0) > 1 && <p className="text-sm text-ink-500">Drag a department onto another to put it under it, or choose Edit and then Under.</p>}
      {moving?.parent_id && <div {...dropOn(null)} className={cn('rounded-lg border border-dashed border-line p-4 text-center text-base text-ink-500', over === 'top' && 'ring')}>Drop here to move it to the top of the company</div>}
      {access && (
        <section aria-labelledby="who-changes" className="flex flex-col items-start gap-2 rounded-lg border border-line bg-surface p-4">
          <h2 id="who-changes" className="text-md font-semibold">Who can change the structure</h2>
          <p className="text-base text-ink-700">Owners, admins and roles with “Change departments” switched on. Give it only to people who manage teams: a head can change their people’s tasks.</p>
          {admin && <Link href="/settings/roles" className="text-base text-primary hover:underline">Change access</Link>}
        </section>
      )}
      {importing && <DepartmentImport<Department> onClose={() => setImporting(false)} onSaved={(d) => { setList(d); setNotice(''); }} />}
      {edit && <DepartmentDialog item={edit === 'new' ? null : edit} all={list ?? []} people={people} onClose={() => setEdit(null)} onSaved={setList} />}
    </div>
  );
}

function DepartmentDialog({ item, all, people, onClose, onSaved }: { item: Department | null; all: Department[]; people: Person[]; onClose: () => void; onSaved: (d: Department[]) => void }) {
  const [f, setF] = useState({ name: item?.name ?? '', parent_id: item?.parent_id ?? '', head_id: item?.head_id ?? '', member_ids: item?.member_ids ?? [] });
  const [error, setError] = useState('');
  const [busy, once] = useOnce();
  // A department cannot go under itself or anything below it.
  const below = withBelow(all, item?.id);
  const save = async () => {
    setError('');
    try {
      const r = await api<{ departments: Department[] }>(item ? `/departments/${item.id}` : '/departments', { method: item ? 'PUT' : 'POST', body: { ...f, parent_id: f.parent_id || null, head_id: f.head_id || null } });
      onSaved(r.departments);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the department');
    }
  };
  return (
    <Modal title={item ? 'Edit department' : 'New department'} onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void once(save); }}>
        <Labeled label="Name"><input required maxLength={100} className={fieldClass} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Labeled>
        <Labeled label="Under"><select className={fieldClass} value={f.parent_id} onChange={(e) => setF({ ...f, parent_id: e.target.value })}><option value="">Top of the company</option>{all.filter((d) => !below.has(d.id)).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Labeled>
        <Labeled label="Head"><select className={fieldClass} value={f.head_id} onChange={(e) => setF({ ...f, head_id: e.target.value })}><option value="">Nobody</option>{f.head_id && !activePeople(people).some((p) => p.id === f.head_id) && <option value={f.head_id}>Someone who has left</option>}{activePeople(people).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Labeled>
        <PeoplePicker label="People (someone added here leaves their other department)" people={people} value={f.member_ids} onChange={(member_ids) => setF({ ...f, member_ids })} />
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        <div className="flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" loading={busy}>Save</Button></div>
      </form>
    </Modal>
  );
}
