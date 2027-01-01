'use client';

import { useEffect, useState } from 'react';
import { CustomFilters } from '@/components/crm/CustomFilters';
import { Button, fieldClass, Labeled } from '@/components/ui';
import type { CustomField } from '@/lib/custom-fields';
import { useGuest } from '@/lib/session';
import { api, PRIORITY_LABEL, RELATED_LABEL, STATUS_LABEL, type Flow, type Person, type Project, type TaskPriority, type TaskStatus } from '@/lib/tasks';

export type TaskQuery = Record<string, string>;
const DUE: [string, string][] = [['today', 'Today'], ['tomorrow', 'Tomorrow'], ['this_week', 'This week'], ['next_week', 'Next week'], ['this_month', 'This month'], ['none', 'No deadline']];
const RANGES = [['due', 'Deadline'], ['created', 'Created'], ['done', 'Completed']] as const;
/** The filters this panel holds; the rest of the query is the tab, the chips, the search and the order. */
export const PANEL_KEYS = ['status', 'priority', 'responsible', 'creator', 'helper', 'watcher', 'project_id', 'tag', 'due', 'due_from', 'due_to', 'created_from', 'created_to', 'done_from', 'done_to', 'related_type', 'flow_id', 'timer', 'favourite'];
const CUSTOM = /^cf_/;
export const panelCount = (q: TaskQuery) => Object.keys(q).filter((k) => q[k] && (PANEL_KEYS.includes(k) || CUSTOM.test(k))).length + (q.view === 'all' ? 1 : 0);

/** Every filter of the task list (TSK-16). Each change shows at once. */
export function TaskFilterPanel({ query: q, onChange, people, projects, fields, inProject }: { query: TaskQuery; onChange: (q: TaskQuery) => void; people: Person[]; projects: Project[]; fields: CustomField[]; inProject?: boolean }) {
  const [flows, setFlows] = useState<Flow[]>([]);
  const guest = useGuest();
  useEffect(() => {
    if (!guest) api<{ flows: Flow[] }>('/task-flows').then((d) => setFlows(d.flows)).catch(() => {});
  }, [guest]);
  const set = (p: TaskQuery) => onChange({ ...q, ...p });
  const select = (key: string, label: string, options: [string, string][], any = 'Any') => (
    <Labeled label={label}>
      <select className={fieldClass} value={q[key] ?? ''} onChange={(e) => set({ [key]: e.target.value })}>
        <option value="">{any}</option>
        {options.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
        {/* A saved view can hold several at once. */}
        {q[key] && !options.some(([v]) => v === q[key]) && <option value={q[key]}>{q[key].includes(',') ? 'Several' : 'Not in the list any more'}</option>}
      </select>
    </Labeled>
  );
  const who = (key: string, label: string) => select(key, label, people.map((p) => [p.id, p.name]), 'Anyone');
  const custom = Object.fromEntries(Object.entries(q).filter(([k, v]) => CUSTOM.test(k) && v));
  return (
    <section aria-label="Filters" className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4">
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3 xl:grid-cols-4">
        {select('status', 'Status', (Object.keys(STATUS_LABEL) as TaskStatus[]).map((s) => [s, STATUS_LABEL[s]]))}
        {select('priority', 'Priority', (Object.keys(PRIORITY_LABEL) as TaskPriority[]).map((s) => [s, PRIORITY_LABEL[s]]))}
        {who('responsible', 'Responsible')}
        {who('creator', 'Created by')}
        {who('helper', 'Participant')}
        {who('watcher', 'Observer')}
        {!inProject && select('project_id', 'Project', [...(guest ? [] : [['none', 'No project'] as [string, string]]), ...projects.map((p) => [p.id, p.name] as [string, string])])}
        {select('due', 'Due', DUE, 'Any time')}
        <Labeled label="Tag">
          <TagInput key={q.tag ?? ''} value={q.tag ?? ''} onCommit={(tag) => set({ tag })} />
        </Labeled>
        {!guest && select('related_type', 'Linked to', Object.entries(RELATED_LABEL))}
        {flows.length > 0 && select('flow_id', 'Flow', flows.map((f) => [f.id, f.name]))}
        {RANGES.map(([k, label]) => (
          <div key={k} role="group" aria-label={label} className="flex flex-col gap-1">
            <span className="text-sm font-medium text-ink-700">{label}: from – to</span>
            <span className="flex gap-1">
              <input type="date" aria-label={`${label} from`} className={`${fieldClass} min-w-0 px-2`} value={q[`${k}_from`] ?? ''} max={q[`${k}_to`] || undefined} onChange={(e) => set({ [`${k}_from`]: e.target.value })} />
              <input type="date" aria-label={`${label} to`} className={`${fieldClass} min-w-0 px-2`} value={q[`${k}_to`] ?? ''} min={q[`${k}_from`] || undefined} onChange={(e) => set({ [`${k}_to`]: e.target.value })} />
            </span>
          </div>
        ))}
      </div>
      <fieldset className="flex flex-wrap gap-x-4 gap-y-2">
        <legend className="pb-1 text-sm font-medium text-ink-700">Task parameters</legend>
        {!inProject && (
          <label className="flex items-center gap-2 text-base">
            <input type="checkbox" className="h-4 w-4" checked={q.view === 'all'} onChange={(e) => set({ view: e.target.checked ? 'all' : '' })} />
            Show tasks I don&apos;t participate in
          </label>
        )}
        {([['favourite', 'In favourites'], ['timer', 'Someone’s timer is running']] as const).map(([k, label]) => (
          <label key={k} className="flex items-center gap-2 text-base">
            <input type="checkbox" className="h-4 w-4" checked={q[k] === '1'} onChange={(e) => set({ [k]: e.target.checked ? '1' : '' })} />
            {label}
          </label>
        ))}
      </fieldset>
      <CustomFilters fields={fields} value={custom} onChange={(v) => onChange({ ...Object.fromEntries(Object.entries(q).filter(([k]) => !CUSTOM.test(k))), ...v })} />
      <Button size="sm" className="self-start" disabled={panelCount(q) === 0} onClick={() => onChange(Object.fromEntries(Object.entries(q).filter(([k, v]) => !PANEL_KEYS.includes(k) && !CUSTOM.test(k) && !(k === 'view' && v === 'all'))))}>
        Clear these filters
      </Button>
    </section>
  );
}

function TagInput({ value, onCommit }: { value: string; onCommit: (v: string) => void }) {
  const [text, setText] = useState(value);
  return <input className={fieldClass} value={text} placeholder="Design" onChange={(e) => setText(e.target.value)} onBlur={() => text.trim() !== value && onCommit(text.trim())} onKeyDown={(e) => e.key === 'Enter' && onCommit(text.trim())} />;
}
