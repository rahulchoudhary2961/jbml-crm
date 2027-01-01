'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowRight, Zap } from 'lucide-react';
import { RowMenu } from '@/components/crm/RowMenu';
import { RuleDialog } from '@/components/tasks/RuleDialog';
import { useTaskBasics } from '@/components/tasks/use-task-basics';
import { Button, confirmAction, fieldClass, Tabs } from '@/components/ui';
import { cn } from '@/components/ui/cn';
import { ruleText, STATE_LABEL, timingText, type RuleBoard, type RulePlace, type RuleRun, type RuleScope, type TaskRule } from '@/lib/task-rules';
import { api, formatDateTime, peopleIn } from '@/lib/tasks';
import { useOnce } from '@/lib/use-once';
import { ErrorState, StateBox } from '../task-ui';

const SCOPES: { id: RuleScope; label: string }[] = [{ id: 'planner', label: 'Planner' }, { id: 'project', label: 'Projects' }, { id: 'status', label: 'Task statuses' }];
const ABOUT: Record<RuleScope, string> = {
  planner: 'For the tasks you take part in, on the stages of your own Planner. Only you see these rules, and they do what you are allowed to do.',
  project: 'For every task of the project, on its columns. Everyone in the project can see these rules.',
  status: 'For the tasks you take part in, by their status. Only you see these rules, and they do what you are allowed to do.',
};

/** Automation of tasks (TSK-21; 21051536): Planner, Projects and Task statuses, each with rules and triggers on its stages. */
export function TaskAutomationView() {
  const router = useRouter();
  const params = useSearchParams();
  const { people, projects } = useTaskBasics();
  const scope = SCOPES.find((s) => s.id === params.get('scope'))?.id ?? 'planner';
  const projectId = scope === 'project' ? params.get('project') ?? projects.find((p) => p.my_role)?.id ?? projects[0]?.id ?? null : null;
  const log = params.get('view') === 'log';
  const where = `scope=${scope}${projectId ? `&project_id=${projectId}` : ''}`;
  const [data, setData] = useState<{ of: string; board: RuleBoard } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const [open, setOpen] = useState<{ place: RulePlace; rule: TaskRule | null } | null>(null);
  const [, once] = useOnce();
  const load = useCallback(async () => {
    if (scope === 'project' && !projectId) return;
    try { setData({ of: where, board: await api<RuleBoard>(`/task-rules?${where}`) }); setError(null); } catch (err) { setError(err); }
  }, [where, scope, projectId]);
  useEffect(() => {
    // Loading data from the API when the page opens is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);
  const go = (q: Record<string, string | null>) => { setNotice(''); setError(null); router.replace(`/tasks/automation?${new URLSearchParams(Object.entries({ scope, ...(projectId ? { project: projectId } : {}), ...q }).filter((e): e is [string, string] => !!e[1]))}`); };
  const board = data?.of === where ? data.board : null;
  const act = (fn: () => Promise<unknown>) => void once(async () => { setNotice(''); try { await fn(); } catch (err) { setNotice(err instanceof Error ? err.message : 'That did not work. Try again.'); } await load(); });
  const can = !!board?.can_edit;

  const column = (p: RulePlace) => {
    const part = (kind: 'trigger' | 'rule') => p.rules.filter((r) => r.kind === kind);
    const card = (r: TaskRule, i: number, all: TaskRule[]) => {
      const name = ruleText(r, people, board!.places, board!.watched);
      const shift = (to: number) => act(() => api(`/task-rules/${r.id}`, { method: 'PUT', body: { position: to } }));
      return (
        <li key={r.id} className={cn('flex items-start gap-2 rounded-md border bg-surface p-3', r.kind === 'trigger' ? 'border-info-line' : 'border-line')}>
          {r.kind === 'trigger' ? <ArrowRight size={16} aria-hidden className="mt-0.5 shrink-0 text-info-strong" /> : <Zap size={16} aria-hidden className="mt-0.5 shrink-0 text-warning" />}
          <span className="min-w-0 flex-1">
            {can ? <button type="button" className="break-words text-left text-base font-medium hover:underline" onClick={() => setOpen({ place: p, rule: r })}>{name}</button> : <span className="break-words text-base font-medium">{name}</span>}
            <span className="block text-sm text-ink-500">{[r.kind === 'rule' ? timingText(r.timing, board!.fields) : r.allow_back ? 'May move back' : '', r.kind === 'rule' && i > 0 ? (r.after_previous ? 'after the previous rule' : 'independently') : '', r.conditions.length ? 'with a condition' : ''].filter(Boolean).join(' · ')}</span>
          </span>
          {can && <RowMenu name={name} actions={[
            { label: 'Edit', onSelect: () => setOpen({ place: p, rule: r }) },
            ...(i > 0 ? [{ label: 'Move up', onSelect: () => shift(i - 1) }] : []),
            ...(i < all.length - 1 ? [{ label: 'Move down', onSelect: () => shift(i + 1) }] : []),
            { label: 'Copy', onSelect: () => act(() => api('/task-rules', { method: 'POST', body: { scope, project_id: projectId, place: p.id, kind: r.kind, type: r.type, config: r.config, conditions: r.conditions, timing: r.timing, after_previous: r.after_previous, allow_back: r.allow_back } })) },
            { label: 'Delete', danger: true, onSelect: () => void confirmAction(`Delete “${name}”? What it still had to do is dropped.`).then((ok) => { if (ok) act(() => api(`/task-rules/${r.id}`, { method: 'DELETE' })); }) },
          ]} />}
        </li>
      );
    };
    const triggers = part('trigger'), rules = part('rule');
    return (
      <section key={p.id} aria-label={`${p.name} stage`} className="flex w-72 shrink-0 flex-col gap-3 self-start rounded-lg bg-surface-subtle p-3">
        <div className="flex items-center justify-between gap-2"><h2 className="break-words text-md font-semibold">{p.name}</h2>{can && <Button size="sm" aria-label={`Add a rule or trigger to ${p.name}`} onClick={() => setOpen({ place: p, rule: null })}>+</Button>}</div>
        {triggers.length > 0 && <div><h3 className="mb-1 text-sm text-ink-500">Triggers bring tasks here</h3><ul className="flex flex-col gap-2">{triggers.map(card)}</ul></div>}
        {rules.length > 0 && <div><h3 className="mb-1 text-sm text-ink-500">Rules run when a task comes here</h3><ul className="flex flex-col gap-2">{rules.map(card)}</ul></div>}
        {!p.rules.length && <p className="text-sm text-ink-500">Nothing set up.</p>}
      </section>
    );
  };

  return (
    <div className="mx-auto flex w-full max-w-design flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div><nav aria-label="Breadcrumb" className="text-sm text-ink-500"><Link href="/tasks" className="text-primary hover:underline">My tasks</Link> / Automation</nav><h1 className="text-xl font-semibold">Automation</h1><p className="text-sm text-ink-500">{ABOUT[scope]}</p></div>
        <div className="flex gap-2"><Button aria-pressed={log} onClick={() => go({ view: log ? null : 'log' })}>{log ? 'Rules' : 'What ran'}</Button>{can && !log && board!.places[0] && <Button variant="primary" onClick={() => setOpen({ place: board!.places[0], rule: null })}>Create</Button>}</div>
      </div>
      <Tabs label="What to automate" idPrefix="automation" tabs={SCOPES} value={scope} onChange={(s) => go({ scope: s, project: null, view: log ? 'log' : null })} />
      {scope === 'project' && projects.length > 0 && <select aria-label="Project" className={cn(fieldClass, 'max-w-sm')} value={projectId ?? ''} onChange={(e) => go({ project: e.target.value })}>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}
      {notice && <p role="alert" className="rounded-md border border-danger-line bg-danger-faint p-3 text-base text-danger-strong">{notice}</p>}
      {scope === 'project' && !projectId ? <StateBox title="No projects yet" action={<Link href="/projects" className="text-primary hover:underline">Open projects</Link>}>Rules for a project work on all of its tasks. Create a project first.</StateBox>
        : error ? <ErrorState error={error} what="automation" onRetry={() => void load()} />
        : log ? <Runs key={where} where={where} people={people} board={board} />
        : !board ? <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">Loading automation…</div>
        : <>{!can && <p className="rounded-md border border-line bg-surface p-3 text-base text-ink-700">{scope === 'project' ? 'You can look at these rules. The owner and the moderators of the project change them, when their role allows automation.' : 'Your role does not allow setting up automation. Ask an administrator.'}</p>}<div className="flex gap-3 overflow-x-auto pb-2">{board.places.map(column)}</div></>}
      {open && board && <RuleDialog key={`${open.place.id}${open.rule?.id ?? ''}`} scope={scope} projectId={projectId} place={open.place} rule={open.rule} board={board} people={peopleIn(people, projectId)} onClose={() => setOpen(null)} onSaved={() => { setOpen(null); void load(); }} />}
    </div>
  );
}

function Runs({ where, people, board }: { where: string; people: ReturnType<typeof useTaskBasics>['people']; board: RuleBoard | null }) {
  const [runs, setRuns] = useState<RuleRun[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const load = useCallback(() => api<{ runs: RuleRun[] }>(`/task-rules/runs?${where}`).then((d) => { setRuns(d.runs); setError(null); }).catch(setError), [where]);
  useEffect(() => { void load(); }, [load]);
  if (error) return <ErrorState error={error} what="list" onRetry={() => void load()} />;
  if (!runs) return <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center text-ink-500">Loading…</div>;
  if (!runs.length) return <StateBox title="Nothing ran yet">Each time a rule or a trigger works on a task, it shows here with how it went.</StateBox>;
  return (
    <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
      {runs.map((r) => (
        <li key={r.id} className="flex flex-wrap items-start justify-between gap-2 px-4 py-3 text-base">
          <span className="min-w-0"><span className="block break-words font-medium">{ruleText(r, people, board?.places, board?.watched)}</span><Link href={`/tasks/${r.task_id}`} className="break-words text-sm text-primary hover:underline">#{r.task_number} {r.task_title}</Link></span>
          <span className="text-sm text-ink-500"><span className={cn('font-medium', r.state === 'done' ? 'text-success-strong' : r.state === 'failed' ? 'text-danger-text' : 'text-ink-700')}>{STATE_LABEL[r.state]}</span>{r.note ? `: ${r.note}` : ''} · {formatDateTime(r.state === 'due' && r.run_at ? r.run_at : r.at)}</span>
        </li>
      ))}
    </ul>
  );
}
