'use client';

import { useState } from 'react';
import { ConditionsInput } from '@/components/crm/ConditionsInput';
import { withChoices } from '@/components/crm/RuleSettings';
import { Button, fieldClass, Labeled, Modal } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import type { Condition } from '@/lib/automation';
import { PART_LABEL, RULE_KINDS, TRIGGER_KINDS, type RuleBoard, type RuleConfig, type RulePlace, type RuleScope, type RuleTiming, type TaskRule } from '@/lib/task-rules';
import { activePeople, api, STATUS_LABEL, type Person, type TaskStatus } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
import { PeoplePicker } from './PeoplePicker';
import { areaClass, Tick } from './TaskFields';

const START: Record<string, RuleConfig> = {
  notify: { people: ['responsible'], message: '' }, comment: { message: '' }, post: { message: '{title} is completed' }, chat: { people: ['responsible', 'creator'], title: '{title}' },
  task: { title: '', person: 'responsible', days: null, description: '' }, subtask: { title: '', person: 'responsible', days: null, description: '' }, assign: { person: '' }, helpers: { people: [] }, observers: { people: [] },
  status: { status: '' }, move: { stage_id: '' }, deadline: { days: 1 }, priority: { priority: 'high' }, deadline_soon: { amount: 2, unit: 'hours' }, overdue: {}, field: { field: 'deadline' },
};
const WORDS = ['title', 'number', 'status', 'assignee', 'creator', 'deadline', 'project'];
const STATUSES = Object.keys(STATUS_LABEL) as TaskStatus[];

/** Choosing and setting up a rule or a trigger (21051536). */
export function RuleDialog({ scope, projectId, place, rule, board, people, onClose, onSaved }: { scope: RuleScope; projectId: string | null; place: RulePlace; rule: TaskRule | null; board: RuleBoard; people: Person[]; onClose: () => void; onSaved: () => void }) {
  const [kind, setKind] = useState<'rule' | 'trigger'>(rule?.kind ?? 'rule');
  const [type, setType] = useState(rule?.type ?? '');
  const [at, setAt] = useState(place.id);
  const [config, setConfig] = useState<RuleConfig>(rule?.config ?? {});
  const [conditions, setConditions] = useState<Condition[][]>(rule?.conditions ?? []);
  const [timing, setTiming] = useState<RuleTiming>(rule?.timing ?? { kind: 'now' });
  const [after, setAfter] = useState(rule?.after_previous ?? true);
  const [back, setBack] = useState(rule?.allow_back ?? false);
  const [error, setError] = useState('');
  const [busy, once] = useOnce();
  const set = (p: RuleConfig) => setConfig({ ...config, ...p });
  const choose = (k: 'rule' | 'trigger', t: string) => { setKind(k); setType(t); setConfig(START[t] ?? {}); };

  if (!type) {
    const card = (k: 'rule' | 'trigger', [t, label, hint]: [string, string, string]) => (
      <button key={t} type="button" onClick={() => choose(k, t)} className="flex min-h-14 flex-col justify-center rounded-md border border-line px-3 py-2 text-left hover:bg-surface-subtle"><span className="text-base font-medium">{label}</span>{hint && <span className="text-sm text-ink-500">{hint}</span>}</button>
    );
    return (
      <Modal title={`Add to “${place.name}”`} onClose={onClose} wide>
        <h3 className="text-md font-semibold">Automation rules for employees</h3>
        <p className="text-sm text-ink-500">What happens when a task comes here.</p>
        {RULE_KINDS.map((g) => (
          <section key={g.group} aria-label={g.group} className="flex flex-col gap-1">
            <h4 className="text-sm font-medium text-ink-700">{g.group}</h4>
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2">{g.items.filter(([t]) => !(t === 'move' && scope === 'status')).map((x) => card('rule', x))}</div>
          </section>
        ))}
        <h3 className="text-md font-semibold">Triggers</h3>
        <p className="text-sm text-ink-500">What brings a task here by itself.</p>
        <div className="grid grid-cols-1 gap-2 md:grid-cols-2">{TRIGGER_KINDS.map((x) => card('trigger', x))}</div>
      </Modal>
    );
  }

  const label = (kind === 'trigger' ? TRIGGER_KINDS : RULE_KINDS.flatMap((g) => g.items)).find(([t]) => t === type)?.[1] ?? type;
  const parts = Object.keys(PART_LABEL).filter((p) => !((type === 'helpers' && p === 'helpers') || (type === 'observers' && p === 'watchers')));
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  const chosen: string[] = config.people ?? [];
  const fields = withChoices(board.fields, activePeople(people).map((p) => ({ id: p.id, name: p.name })));
  const dates = board.fields.filter((f) => f.type === 'date' || f.type === 'datetime');
  const status = (
    <Labeled label="Status"><select required className={fieldClass} value={config.status ?? ''} onChange={(e) => set({ status: e.target.value })}><option value="">Choose a status</option>{STATUSES.filter((s) => scope !== 'status' || s !== at).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}</select></Labeled>
  );
  const save = () => once(async () => {
    setError('');
    const body = { place: at, kind, type, config, conditions, timing, after_previous: after, allow_back: back };
    try {
      await api(rule ? `/task-rules/${rule.id}` : '/task-rules', { method: rule ? 'PUT' : 'POST', body: rule ? body : { scope, project_id: projectId, ...body } });
      onSaved();
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not save the rule'); }
  });
  return (
    <Modal title={label} onClose={onClose} wide>
      <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        {(type === 'notify' || type === 'helpers' || type === 'observers' || type === 'chat') && (
          <>
            <fieldset className="flex flex-col gap-1"><legend className="text-sm font-medium text-ink-700">{type === 'notify' ? 'Who' : type === 'chat' ? 'Who is in the chat' : 'Who to add'}</legend>
              {parts.map((p) => <Tick key={p} checked={chosen.includes(p)} onChange={(on) => set({ people: on ? [...chosen, p] : chosen.filter((x) => x !== p) })}>{cap(PART_LABEL[p])}</Tick>)}
            </fieldset>
            <PeoplePicker label="And these people" people={people} value={chosen.filter((p) => !PART_LABEL[p])} onChange={(ids) => set({ people: [...chosen.filter((p) => PART_LABEL[p]), ...ids] })} />
          </>
        )}
        {(type === 'task' || type === 'subtask' || type === 'chat') && <Labeled label={type === 'chat' ? 'Name of the chat (optional)' : 'Title'}><input required={type !== 'chat'} maxLength={type === 'chat' ? 100 : 500} className={fieldClass} value={config.title ?? ''} onChange={(e) => set({ title: e.target.value })} /></Labeled>}
        {(type === 'task' || type === 'subtask') && <Labeled label="Description (optional)"><textarea maxLength={5000} className={cn(areaClass, 'min-h-16')} value={config.description ?? ''} onChange={(e) => set({ description: e.target.value })} /></Labeled>}
        {(type === 'notify' || type === 'comment' || type === 'post') && <Labeled label={type === 'notify' ? 'Message (optional)' : type === 'post' ? 'Post' : 'Message'}><textarea required={type !== 'notify'} maxLength={type === 'notify' ? 300 : 5000} className={cn(areaClass, 'min-h-16')} value={config.message ?? ''} onChange={(e) => set({ message: e.target.value })} /></Labeled>}
        {['notify', 'comment', 'post', 'task', 'subtask', 'chat'].includes(type) && <p className="text-sm text-ink-500">These words are filled in from the task: {WORDS.map((w) => `{${w}}`).join(' ')}</p>}
        {(type === 'assign' || type === 'task' || type === 'subtask') && (
          <Labeled label="Assignee"><select required className={fieldClass} value={config.person ?? ''} onChange={(e) => set({ person: e.target.value })}>
            <option value="">Choose a person</option>
            {type !== 'assign' && <option value="responsible">The assignee of this task</option>}
            <option value="creator">The creator of this task</option>
            {activePeople(people).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select></Labeled>
        )}
        {(type === 'deadline' || type === 'task' || type === 'subtask') && <Labeled label={type === 'deadline' ? 'Working days from then' : 'Deadline: working days from then (optional)'}><input type="number" min={0} max={365} required={type === 'deadline'} className={fieldClass} value={config.days ?? ''} onChange={(e) => set({ days: e.target.value === '' ? null : Number(e.target.value) })} /></Labeled>}
        {type === 'status' && status}
        {type === 'priority' && <Labeled label="Priority"><select className={fieldClass} value={config.priority} onChange={(e) => set({ priority: e.target.value })}><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option></select></Labeled>}
        {type === 'move' && <Labeled label="Stage"><select required className={fieldClass} value={config.stage_id ?? ''} onChange={(e) => set({ stage_id: e.target.value })}><option value="">Choose a stage</option>{board.places.filter((p) => p.id !== at).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Labeled>}
        {type === 'field' && <Labeled label="Field"><select className={fieldClass} value={config.field} onChange={(e) => set({ field: e.target.value })}>{Object.entries(board.watched).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Labeled>}
        {type === 'deadline_soon' && (
          <div className="grid grid-cols-2 gap-3">
            <Labeled label="Before the deadline"><input type="number" required min={1} max={365} className={fieldClass} value={config.amount ?? ''} onChange={(e) => set({ amount: Number(e.target.value) })} /></Labeled>
            <Labeled label="Unit"><select className={fieldClass} value={config.unit} onChange={(e) => set({ unit: e.target.value })}><option value="minutes">Minutes</option><option value="hours">Hours</option><option value="days">Days</option></select></Labeled>
          </div>
        )}

        {rule && <Labeled label="Stage it is on"><select className={fieldClass} value={at} onChange={(e) => setAt(e.target.value)}>{board.places.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Labeled>}
        {kind === 'rule' && (
          <>
            <Labeled label="Execution"><select className={fieldClass} value={after ? 'after' : 'free'} onChange={(e) => setAfter(e.target.value === 'after')}><option value="after">After the previous rule</option><option value="free">Independently of the other rules</option></select></Labeled>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <Labeled label="Time"><select className={fieldClass} value={timing.kind} onChange={(e) => { const k = e.target.value as RuleTiming['kind']; setTiming(k === 'delay' ? { kind: k, amount: 1, unit: 'hours' } : k === 'date' ? { kind: k, amount: 1, unit: 'days', direction: 'before', field: 'deadline' } : k === 'exact' ? { kind: k, exact: '' } : { kind: 'now' }); }}><option value="now">Immediately</option><option value="delay">After a delay</option><option value="date">Around a date of the task</option><option value="exact">At an exact time</option></select></Labeled>
              {(timing.kind === 'delay' || timing.kind === 'date') && (
                <>
                  <Labeled label="How long"><input type="number" required min={timing.kind === 'date' ? 0 : timing.unit === 'minutes' ? 10 : 1} className={fieldClass} value={timing.amount ?? ''} onChange={(e) => setTiming({ ...timing, amount: Number(e.target.value) })} /></Labeled>
                  <Labeled label="Unit"><select className={fieldClass} value={timing.unit} onChange={(e) => setTiming({ ...timing, unit: e.target.value as 'hours' })}><option value="minutes">Minutes</option><option value="hours">Hours</option><option value="days">Days</option></select></Labeled>
                </>
              )}
              {timing.kind === 'date' && (
                <>
                  <Labeled label="Before or after"><select className={fieldClass} value={timing.direction} onChange={(e) => setTiming({ ...timing, direction: e.target.value as 'before' })}><option value="before">Before</option><option value="after">After</option></select></Labeled>
                  <Labeled label="Date"><select className={fieldClass} value={timing.field} onChange={(e) => setTiming({ ...timing, field: e.target.value })}>{dates.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</select></Labeled>
                </>
              )}
              {timing.kind === 'exact' && <Labeled label="Date and time (IST)"><input type="datetime-local" required className={fieldClass} value={timing.exact ?? ''} onChange={(e) => setTiming({ ...timing, exact: e.target.value })} /></Labeled>}
            </div>
            {timing.kind !== 'now' && <Tick checked={!!timing.work_hours} onChange={(on) => setTiming({ ...timing, work_hours: on })}>Only in working hours</Tick>}
          </>
        )}
        <ConditionsInput legend="Condition" none={kind === 'rule' ? 'None: it runs for every task.' : 'None: it moves every task.'} fields={fields} operators={board.operators} value={conditions} onChange={setConditions} />
        {kind === 'trigger' && <Tick checked={back} onChange={setBack}>Allow moving back to a previous stage</Tick>}
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">{!rule && <Button onClick={() => { setType(''); setError(''); }}>Back</Button>}<Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" loading={busy}>Save</Button></div>
      </form>
    </Modal>
  );
}
