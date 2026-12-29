'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { CardHead, panelClass } from '@/components/tasks/TaskCards';
import { useTaskBasics } from '@/components/tasks/use-task-basics';
import { Button, fieldBase, KpiTile, Labeled, Modal, StatusChip, Tabs } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { api, formatDateTime, hoursText, personById, shiftDay, STATUS_LABEL, STATUS_TONE, todayIst, type Person, type TaskStatus } from '@/lib/tasks';
import { ErrorState, StateBox } from '../task-ui';

type Kind = 'time' | 'on-time' | 'efficiency';
interface Time { total: number; people: { user_id: string; seconds: number; tasks: number }[]; projects: { project_id: string | null; project_name: string | null; seconds: number; tasks: number }[]; tasks: { id: string; number: number; title: string; user_id: string; project_name: string | null; time_estimate_minutes: number | null; seconds: number }[] }
interface Share { due: number; on_time: number; share: number | null }
interface OnTime { total: Share; people: (Share & { user_id: string })[]; departments: (Share & { department_id: string | null; name: string | null })[] }
interface Efficiency { people: { user_id: string; tasks: number; late: number; efficiency: number }[] }
type Answer = { kind: 'time'; d: Time } | { kind: 'on-time'; d: OnTime } | { kind: 'efficiency'; d: Efficiency };

const TABS: { id: Kind; label: string }[] = [{ id: 'time', label: 'Time' }, { id: 'on-time', label: 'On time' }, { id: 'efficiency', label: 'Efficiency' }];
const ABOUT: Record<Kind, string> = {
  time: 'Time people recorded on tasks in this period. A timer counts once it is stopped.',
  'on-time': 'Tasks finished by their deadline, out of the tasks due in this period. Deadlines still ahead are not counted.',
  efficiency: 'Tasks in work in this period that did not go over their deadline, out of all of them.',
};
const month = (d: string) => `${d.slice(0, 7)}-01`;
const periods = () => {
  const t = todayIst();
  const last = shiftDay(month(t), -1);
  return { week: [shiftDay(t, -((new Date(`${t}T00:00:00Z`).getUTCDay() + 6) % 7)), t], month: [month(t), t], last: [month(last), last], quarter: [shiftDay(t, -89), t] } as Record<string, [string, string]>;
};
const PERIOD: Record<string, string> = { week: 'This week', month: 'This month', last: 'Last month', quarter: 'Last 90 days', own: 'Own dates' };

/** Reports on tasks: time (TSK-11), on-time completion (TSK-12) and efficiency (TSK-19). */
export function ReportsView() {
  const [kind, setKind] = useState<Kind>('time');
  const [period, setPeriod] = useState('month');
  const [[from, to], setDates] = useState<[string, string]>(() => periods().month);
  const [project, setProject] = useState('');
  const [data, setData] = useState<Answer | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [person, setPerson] = useState<string | null>(null);
  const { people, projects } = useTaskBasics();
  const q = `from=${from}&to=${to}${project ? `&project_id=${project}` : ''}`;
  const good = !!from && !!to && from <= to;
  const asked = useRef(0);
  const load = useCallback(async () => {
    if (!good) return;
    const mine = ++asked.current;
    try {
      const d = await api(`/task-reports/${kind}?${q}`);
      if (mine !== asked.current) return;
      setData({ kind, d } as Answer);
      setError(null);
    } catch (err) {
      if (mine === asked.current) setError(err);
    }
  }, [kind, q, good]);
  useEffect(() => {
    // Loading data from the API when the page opens or the question changes is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);
  const name = (id: string) => personById(people, id)?.name ?? 'Someone who has left';
  const empty = <StateBox title="Nothing in this period">Choose other dates or another project.</StateBox>;

  return (
    <div className="mx-auto flex max-w-design flex-col gap-4">
      <div><h1 className="text-3xl font-semibold">Task reports</h1><p className="text-base text-ink-500">Counted from the tasks you can see.</p></div>
      <Tabs tabs={TABS} value={kind} onChange={(k) => setKind(k as Kind)} label="Reports" idPrefix="reports" />
      <div className="flex flex-wrap items-end gap-3">
        <Labeled label="Period"><select className={fieldBase} value={period} onChange={(e) => { setPeriod(e.target.value); const p = periods()[e.target.value]; if (p) setDates(p); }}>{Object.entries(PERIOD).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Labeled>
        <Labeled label="From"><input type="date" className={fieldBase} value={from} onChange={(e) => { setPeriod('own'); setDates([e.target.value, to]); }} /></Labeled>
        <Labeled label="To"><input type="date" className={fieldBase} value={to} min={from} onChange={(e) => { setPeriod('own'); setDates([from, e.target.value]); }} /></Labeled>
        <Labeled label="Project"><select className={cn(fieldBase, 'max-w-56')} value={project} onChange={(e) => setProject(e.target.value)}><option value="">All tasks</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Labeled>
      </div>
      <p className="text-sm text-ink-500">{ABOUT[kind]}</p>
      <div role="tabpanel" aria-labelledby={`reports-${kind}`} className="flex flex-col gap-4">
        {!good ? <StateBox title="Check the dates">The period needs a first and a last day, in that order.</StateBox>
          : error ? <ErrorState error={error} what="report" onRetry={() => void load()} />
          : data?.kind !== kind ? <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">Loading report…</div>
          : data.kind === 'time' ? (!data.d.total ? empty : (
            <>
              <div className="flex flex-wrap gap-3"><KpiTile label="Time recorded" value={hoursText(data.d.total)} /><KpiTile label="People" value={data.d.people.length} /><KpiTile label="Tasks" value={new Set(data.d.tasks.map((t) => t.id)).size} /></div>
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <Bars title="By person" rows={data.d.people.map((p) => ({ key: p.user_id, label: name(p.user_id), value: p.seconds, text: hoursText(p.seconds), note: `${p.tasks} task${p.tasks === 1 ? '' : 's'}` }))} />
                <Bars title="By project" rows={data.d.projects.map((p) => ({ key: p.project_id ?? 'none', label: p.project_id ? p.project_name ?? 'A project you cannot open' : 'No project', value: p.seconds, text: hoursText(p.seconds), note: `${p.tasks} task${p.tasks === 1 ? '' : 's'}` }))} />
              </div>
              <Table title="By task" heads={['Task', 'Person', 'Project', 'Recorded', 'Planned for the task']} note={data.d.tasks.length === 500 ? 'The 500 rows with the most time.' : undefined}>
                {data.d.tasks.map((t) => <tr key={`${t.id}${t.user_id}`} className="border-t border-line-subtle"><Td><Link href={`/tasks/${t.id}`} className="text-primary hover:underline">#{t.number} {t.title}</Link></Td><Td>{name(t.user_id)}</Td><Td>{t.project_name ?? '—'}</Td><Td>{hoursText(t.seconds)}</Td><Td>{t.time_estimate_minutes ? hoursText(t.time_estimate_minutes * 60) : '—'}</Td></tr>)}
              </Table>
            </>
          )) : data.kind === 'on-time' ? (!data.d.total.due ? empty : (
            <>
              <div className="flex flex-wrap gap-3"><KpiTile label="Finished on time" value={`${data.d.total.share ?? 0}%`} /><KpiTile label="Tasks due" value={data.d.total.due} /><KpiTile label="Late or still open" value={data.d.total.due - data.d.total.on_time} /></div>
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <Bars title="By person" full={100} rows={data.d.people.map((p) => ({ key: p.user_id, label: name(p.user_id), value: p.share ?? 0, text: `${p.share ?? 0}%`, note: `${p.on_time} of ${p.due}` }))} />
                <Bars title="By department" full={100} rows={data.d.departments.map((p) => ({ key: p.department_id ?? 'none', label: p.name ?? 'No department', value: p.share ?? 0, text: `${p.share ?? 0}%`, note: `${p.on_time} of ${p.due}` }))} />
              </div>
            </>
          )) : !data.d.people.length ? empty : (
            <Bars title="By person" full={100} onPick={setPerson} rows={data.d.people.map((p) => ({ key: p.user_id, label: name(p.user_id), value: p.efficiency, text: `${p.efficiency}%`, note: `${p.late} late of ${p.tasks}` }))} />
          )}
      </div>
      {person && <PersonTasks id={person} q={q} people={people} onClose={() => setPerson(null)} />}
    </div>
  );
}

const Td = ({ children }: { children: ReactNode }) => <td className="py-2 pr-4">{children}</td>;
function Table({ title, heads, note, children }: { title: string; heads: string[]; note?: string; children: ReactNode }) {
  return (
    <section className={panelClass} aria-label={title}>
      <CardHead id={`t-${title}`} title={title} />
      {note && <p className="text-sm text-ink-500">{note}</p>}
      <div className="overflow-x-auto"><table className="w-full text-left text-base"><thead><tr className="text-sm text-ink-500">{heads.map((h) => <th key={h} className="whitespace-nowrap py-2 pr-4 font-medium">{h}</th>)}</tr></thead><tbody>{children}</tbody></table></div>
    </section>
  );
}

/** One measure per row: the bar shows it, the number says it. */
function Bars({ title, rows, full, onPick }: { title: string; rows: { key: string; label: string; value: number; text: string; note: string }[]; full?: number; onPick?: (key: string) => void }) {
  const top = full ?? Math.max(1, ...rows.map((r) => r.value));
  return (
    <section className={panelClass} aria-label={title}>
      <CardHead id={`b-${title}`} title={title} />
      <ul className="flex flex-col gap-3">
        {rows.map((r) => (
          <li key={r.key} className="grid grid-cols-3 items-center gap-3 text-base" title={`${r.label}: ${r.text}, ${r.note}`}>
            {onPick ? <button type="button" className="truncate text-left text-primary hover:underline" onClick={() => onPick(r.key)}>{r.label}</button> : <span className="truncate">{r.label}</span>}
            <span aria-hidden="true" className="h-3 bg-surface-track"><span className="block h-full rounded-r bg-chart-1" style={{ width: `${(r.value / top) * 100}%` }} /></span>
            <span><span className="font-semibold">{r.text}</span> <span className="text-sm text-ink-500">{r.note}</span></span>
          </li>
        ))}
      </ul>
    </section>
  );
}

interface Judged { id: string; number: number; title: string; status: TaskStatus; deadline: string | null; late: boolean }
function PersonTasks({ id, q, people, onClose }: { id: string; q: string; people: Person[]; onClose: () => void }) {
  const [tasks, setTasks] = useState<Judged[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api<{ tasks: Judged[] }>(`/task-reports/efficiency/${id}?${q}`).then((d) => setTasks(d.tasks)).catch((e) => setError(e instanceof Error ? e.message : 'Could not load the tasks'));
  }, [id, q]);
  return (
    <Modal title={`Tasks of ${personById(people, id)?.name ?? 'this person'}`} onClose={onClose} wide>
      {error ? <p role="alert" className="text-danger-text">{error}</p> : !tasks ? <p role="status" className="text-ink-500">Loading…</p> : (
        <ul className="divide-y divide-line">
          {tasks.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-base">
              <Link href={`/tasks/${t.id}`} className="min-w-0 break-words text-primary hover:underline">#{t.number} {t.title}</Link>
              <span className="flex items-center gap-2 text-sm text-ink-500">{t.deadline ? formatDateTime(t.deadline) : 'No deadline'}<StatusChip tone={STATUS_TONE[t.status]}>{STATUS_LABEL[t.status]}</StatusChip>{t.late && <StatusChip tone="danger">Went over</StatusChip>}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="flex justify-end"><Button onClick={onClose}>Close</Button></div>
    </Modal>
  );
}
