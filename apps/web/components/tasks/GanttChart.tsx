'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { cn } from '@/components/ui/cn';
import { formatDay, LINK_LABEL, personById, shiftDay, todayIst, type LinkKind, type Person, type TaskCard } from '@/lib/tasks';

export type GanttTask = TaskCard & { can_edit: boolean };
export interface GanttLink { predecessor_id: string; successor_id: string; kind: LinkKind }
export type Zoom = 'days' | 'weeks' | 'months';
type Span = { s: string; e: string };
type Drag = { id: string; mode: 'move' | 'start' | 'end'; by: number };

const DAY: Record<Zoom, number> = { days: 36, weeks: 18, months: 6 };
const ROW = 36;
const num = (d: string) => Math.round(Date.parse(`${d}T00:00:00Z`) / 86_400_000);
const spanOf = (t: TaskCard): Span | null => {
  const s = t.plan_start ?? t.plan_end;
  const e = t.plan_end ?? t.plan_start;
  return s && e ? { s, e } : null;
};
/** The dark part of a bar: finished, or the share of the checklist that is ticked, or of the planned time that is used. */
const doneShare = (t: TaskCard) =>
  t.status === 'done' ? 1 : t.checklist_total ? t.checklist_done / t.checklist_total : t.time_estimate_minutes ? Math.min(0.95, (t.time_spent ?? 0) / 60 / t.time_estimate_minutes) : 0;

/** Tasks that cannot finish later without moving the end of the whole plan: no working day of room is left (TSK-09). */
export function criticalPath(tasks: GanttTask[], links: GanttLink[], working: (d: string) => boolean): Set<string> {
  const linked = new Set(links.flatMap((l) => [l.predecessor_id, l.successor_id]));
  const parents = new Set(tasks.map((t) => t.parent_task_id));
  const plan = new Map<string, { s: number; e: number }>();
  for (const t of tasks) {
    const p = spanOf(t);
    if (p && (linked.has(t.id) || !parents.has(t.id))) plan.set(t.id, { s: num(p.s), e: num(p.e) });
  }
  if (!plan.size) return new Set();
  const end = Math.max(...[...plan.values()].map((p) => p.e));
  const latest = new Map<string, number>();
  const after = new Map<string, GanttLink[]>();
  for (const l of links) after.set(l.predecessor_id, [...(after.get(l.predecessor_id) ?? []), l]);
  /** The last day this task may finish. */
  const late = (id: string): number => {
    const known = latest.get(id);
    if (known !== undefined) return known;
    latest.set(id, end);
    const me = plan.get(id)!;
    let lf = end;
    for (const l of after.get(id) ?? []) {
      const next = plan.get(l.successor_id);
      if (!next) continue;
      const nf = late(l.successor_id);
      const ns = nf - (next.e - next.s);
      const long = me.e - me.s;
      lf = Math.min(lf, { finish_start: ns - 1, start_start: ns + long, finish_finish: nf, start_finish: nf + long }[l.kind]);
    }
    latest.set(id, lf);
    return lf;
  };
  const out = new Set<string>();
  for (const [id, p] of plan) {
    const lf = late(id);
    let room = 0;
    for (let d = p.e + 1; d <= lf && !room; d++) if (working(new Date(d * 86_400_000).toISOString().slice(0, 10))) room++;
    if (!room) out.add(id);
  }
  return out;
}

export function GanttChart({ tasks, links, people, zoom, critical, working, onDates, onLink, onUnlink }: {
  tasks: GanttTask[];
  links: GanttLink[];
  people: Person[];
  zoom: Zoom;
  critical: Set<string> | null;
  working: (d: string) => boolean;
  onDates: (t: GanttTask, start: string, end: string) => void;
  onLink: (from: GanttTask, to: GanttTask) => void;
  onUnlink: (l: GanttLink) => void;
}) {
  const w = DAY[zoom];
  const today = todayIst();
  const box = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const origin = useRef(0);
  const [line, setLine] = useState<{ from: string; x: number; y: number } | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const [closed, setClosed] = useState<Set<string>>(new Set());

  /** Subtasks under their parent; a parent's bar reaches over all of them. */
  const rows = useMemo(() => {
    const ids = new Set(tasks.map((t) => t.id));
    const under = new Map<string, GanttTask[]>();
    for (const t of tasks) if (t.parent_task_id && ids.has(t.parent_task_id)) under.set(t.parent_task_id, [...(under.get(t.parent_task_id) ?? []), t]);
    const out: { task: GanttTask; depth: number; group: Span | null; kids: number }[] = [];
    const cover = (t: GanttTask): Span | null =>
      [spanOf(t), ...(under.get(t.id) ?? []).map(cover)].reduce<Span | null>((a, b) => (!a ? b : !b ? a : { s: a.s < b.s ? a.s : b.s, e: a.e > b.e ? a.e : b.e }), null);
    const add = (t: GanttTask, depth: number) => {
      const kids = under.get(t.id) ?? [];
      out.push({ task: t, depth, group: kids.length ? cover(t) : null, kids: kids.length });
      if (!closed.has(t.id)) kids.forEach((k) => add(k, depth + 1));
    };
    tasks.filter((t) => !t.parent_task_id || !ids.has(t.parent_task_id)).forEach((t) => add(t, 0));
    return out;
  }, [tasks, closed]);

  const [first, days] = useMemo(() => {
    const spans = tasks.map(spanOf).filter((x): x is Span => !!x);
    let from = spans.reduce((a, p) => (p.s < a ? p.s : a), today);
    let to = spans.reduce((a, p) => (p.e > a ? p.e : a), today);
    from = shiftDay(from, -7);
    from = shiftDay(from, -((new Date(`${from}T00:00:00Z`).getUTCDay() + 6) % 7));
    to = shiftDay(to, zoom === 'months' ? 60 : 21);
    // A date typed wrong must not make a chart of a hundred years.
    return [from, Math.min(1500, Math.max(zoom === 'months' ? 180 : 56, num(to) - num(from) + 1))];
  }, [tasks, today, zoom]);
  const x = (d: string) => (num(d) - num(first)) * w;
  const width = days * w;

  useEffect(() => {
    if (box.current) box.current.scrollLeft = Math.max(0, x(today) - 4 * w);
    // Only when the scale changes: a change of dates must not move the chart under the hand.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoom]);

  const moved = (t: GanttTask): Span | null => {
    const p = spanOf(t);
    if (!p || drag?.id !== t.id) return p;
    const s = drag.mode === 'end' ? p.s : shiftDay(p.s, drag.by);
    const e = drag.mode === 'start' ? p.e : shiftDay(p.e, drag.by);
    return s > e ? (drag.mode === 'start' ? { s: e, e } : { s, e: s }) : { s, e };
  };
  const commit = (t: GanttTask) => {
    const before = spanOf(t);
    const next = moved(t);
    setDrag(null);
    if (before && next && (before.s !== next.s || before.e !== next.e)) onDates(t, next.s, next.e);
  };
  const down = (e: PointerEvent, t: GanttTask, mode: Drag['mode']) => {
    if (!t.can_edit || e.button) return;
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).closest<HTMLElement>('[data-bar]')?.focus();
    e.currentTarget.setPointerCapture(e.pointerId);
    origin.current = e.clientX;
    setDrag({ id: t.id, mode, by: 0 });
  };
  const pull = (e: PointerEvent, t: GanttTask) => {
    if (drag?.id !== t.id || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const by = Math.round((e.clientX - origin.current) / w);
    if (by !== drag.by) setDrag({ ...drag, by });
  };
  const handlers = (t: GanttTask, mode: Drag['mode']) => ({
    onPointerDown: (e: PointerEvent) => down(e, t, mode), onPointerMove: (e: PointerEvent) => pull(e, t), onPointerUp: () => drag?.id === t.id && commit(t), onPointerCancel: () => setDrag(null),
  });
  // Arrow keys move a bar, with Shift its end; Enter saves, Escape puts it back.
  const keys = (e: KeyboardEvent, t: GanttTask) => {
    if (!t.can_edit) return;
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (step) {
      e.preventDefault();
      const mode = e.shiftKey ? 'end' : 'move';
      setDrag((d) => ({ id: t.id, mode, by: (d?.id === t.id && d.mode === mode ? d.by : 0) + step }));
    } else if (e.key === 'Enter' && drag?.id === t.id) commit(t);
    else if (e.key === 'Escape') setDrag(null);
  };
  const spot = (e: PointerEvent) => {
    const r = area.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const ticks = useMemo(() => {
    const out: { at: number; label: string }[] = [];
    for (let i = 0; i < days; i++) {
      const d = shiftDay(first, i);
      const date = new Date(`${d}T00:00:00Z`);
      const part = (o: Intl.DateTimeFormatOptions) => date.toLocaleDateString('en-GB', { ...o, timeZone: 'UTC' });
      if (zoom === 'days') out.push({ at: i, label: i === 0 || date.getUTCDate() === 1 ? part({ day: 'numeric', month: 'short' }) : String(date.getUTCDate()) });
      else if (zoom === 'weeks' ? date.getUTCDay() === 1 : date.getUTCDate() === 1) out.push({ at: i, label: zoom === 'weeks' ? part({ day: 'numeric', month: 'short' }) : part({ month: 'short', year: 'numeric' }) });
    }
    return out;
  }, [first, days, zoom]);
  const off = useMemo(() => (zoom === 'months' ? [] : Array.from({ length: days }, (_, i) => i).filter((i) => !working(shiftDay(first, i)))), [first, days, zoom, working]);

  const at = new Map(rows.map((r, i) => [r.task.id, i]));
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const arrows = links.flatMap((l) => {
    const a = byId.get(l.predecessor_id);
    const b = byId.get(l.successor_id);
    const p = a && moved(a);
    const q = b && moved(b);
    const i = at.get(l.predecessor_id);
    const j = at.get(l.successor_id);
    if (!a || !b || !p || !q || i === undefined || j === undefined) return [];
    const x1 = l.kind.startsWith('finish') ? x(p.e) + w : x(p.s);
    const x2 = l.kind.endsWith('start') ? x(q.s) : x(q.e) + w;
    const out = l.kind.startsWith('finish') ? 8 : -8;
    const into = l.kind.endsWith('start') ? -8 : 8;
    const y1 = i * ROW + ROW / 2;
    const y2 = j * ROW + ROW / 2;
    const mid = y2 > y1 ? y2 - ROW / 2 : y2 + ROW / 2;
    const straight = into < 0 && out > 0 && x1 + out <= x2 + into;
    const d = straight ? `M${x1} ${y1}H${x1 + out}V${y2}H${x2}` : `M${x1} ${y1}H${x1 + out}V${mid}H${x2 + into}V${y2}H${x2}`;
    return [{ l, d, a, b, hot: !!critical?.has(a.id) && critical.has(b.id) }];
  });

  return (
    <div ref={box} className="overflow-x-auto rounded-lg border border-line bg-surface" role="region" aria-label="Gantt chart" tabIndex={0}>
      <div className="flex" style={{ width: 'max-content' }}>
        <div className="sticky left-0 z-10 w-40 shrink-0 border-r border-line bg-surface md:w-72">
          <div className="flex h-9 items-center border-b border-line px-3 text-sm text-ink-500">Task · responsible</div>
          {rows.map(({ task: t, depth, kids }) => (
            <div key={t.id} className="flex items-center gap-1 border-b border-line-subtle px-3" style={{ height: ROW, paddingLeft: 12 + Math.min(depth, 4) * 14 }}>
              {kids > 0 && <button type="button" aria-expanded={!closed.has(t.id)} aria-label={`Subtasks of ${t.title}`} className="w-4 shrink-0 text-ink-500" onClick={() => setClosed((c) => { const n = new Set(c); if (!n.delete(t.id)) n.add(t.id); return n; })}>{closed.has(t.id) ? '▸' : '▾'}</button>}
              <Link href={`/tasks/${t.id}`} title={t.title} className={cn('min-w-0 flex-1 truncate text-base hover:underline', kids > 0 && 'font-semibold', t.status === 'done' && 'text-ink-500 line-through')}>{t.title}</Link>
              <span className="hidden max-w-20 truncate text-xs text-ink-500 md:block">{personById(people, t.responsible_id)?.name.split(' ')[0]}</span>
            </div>
          ))}
        </div>
        <div className="relative" style={{ width }}>
          <div className="relative h-9 border-b border-line text-sm text-ink-500" aria-hidden="true">
            {ticks.map((t) => <span key={t.at} className="absolute flex h-full items-center whitespace-nowrap border-l border-line pl-1" style={{ left: t.at * w }}>{t.label}</span>)}
          </div>
          <div ref={area} className="relative" style={{ height: rows.length * ROW }}>
            {off.map((i) => <div key={i} aria-hidden="true" className="absolute inset-y-0 bg-surface-subtle" style={{ left: i * w, width: w }} />)}
            {rows.map(({ task }, i) => <div key={task.id} aria-hidden="true" className="absolute inset-x-0 border-b border-line-subtle" style={{ top: i * ROW, height: ROW }} />)}
            <svg className="absolute inset-0" width={width} height={rows.length * ROW} role="group" aria-label="Dependencies">
              <defs><marker id="gantt-arrow" viewBox="0 0 6 6" refX="6" refY="3" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0L6 3L0 6Z" className="fill-ink-600" /></marker></defs>
              {arrows.map(({ l, d, a, b, hot }) => (
                <g key={`${l.predecessor_id}${l.successor_id}`} className={cn(b.can_edit && 'cursor-pointer')} onClick={() => b.can_edit && onUnlink(l)}>
                  <title>{`“${b.title}”: ${LINK_LABEL[l.kind].toLowerCase().replace('the other', `“${a.title}”`)}${b.can_edit ? '. Click to remove.' : ''}`}</title>
                  <path d={d} fill="none" stroke="transparent" strokeWidth="10" />
                  <path d={d} fill="none" className={hot ? 'stroke-ink' : 'stroke-ink-400'} strokeWidth={hot ? 2 : 1} markerEnd="url(#gantt-arrow)" />
                </g>
              ))}
              {line && at.has(line.from) && <line x1={x(spanOf(byId.get(line.from)!)!.e) + w} y1={at.get(line.from)! * ROW + ROW / 2} x2={line.x} y2={line.y} className="stroke-primary" strokeWidth="2" strokeDasharray="4 4" />}
            </svg>
            {rows.map(({ task: t, group }, i) => {
              const p = moved(t);
              const top = i * ROW;
              if (group) return <div key={t.id} role="img" aria-label={`${t.title}: group of tasks, ${formatDay(group.s)} to ${formatDay(group.e)}`} title={`${t.title} · ${formatDay(group.s)} – ${formatDay(group.e)}`} className="absolute h-2 rounded-full bg-ink-600" style={{ left: x(group.s), width: x(group.e) - x(group.s) + w, top: top + 14 }} />;
              if (!p) {
                return t.can_edit && (
                  <button key={t.id} type="button" className="absolute h-6 rounded border border-dashed border-line-strong bg-surface px-2 text-xs text-ink-500 hover:text-ink" style={{ left: x(today) + 4, top: top + 6 }}
                    onClick={() => { const end = t.deadline ? new Date(Date.parse(t.deadline) + 330 * 60_000).toISOString().slice(0, 10) : today; onDates(t, today, end > today ? end : today); }}>
                    + Plan “{t.title.length > 24 ? `${t.title.slice(0, 24)}…` : t.title}”
                  </button>
                );
              }
              const late = t.is_overdue;
              const who = personById(people, t.responsible_id)?.name ?? 'Someone';
              const label = `${t.title} · ${who} · ${formatDay(p.s)} – ${formatDay(p.e)}${late ? ' · overdue' : ''}${critical?.has(t.id) ? ' · on the critical path' : ''}`;
              const wide = x(p.e) - x(p.s) + w;
              return (
                <div key={t.id}>
                  <div
                    data-bar={t.id} tabIndex={0} role="group" aria-label={`${label}${t.can_edit ? '. Arrow keys move it, Shift with arrows changes the end, Enter saves.' : ''}`} title={label}
                    onKeyDown={(e) => keys(e, t)} onBlur={() => drag?.id === t.id && commit(t)} {...handlers(t, 'move')}
                    className={cn('group absolute flex touch-none select-none', t.is_milestone ? 'h-5 w-5 bg-ink' : cn('h-5 overflow-visible rounded', late ? 'bg-danger-line' : 'bg-chart-blue-lighter'), t.can_edit ? 'cursor-grab active:cursor-grabbing' : 'cursor-default', critical && (critical.has(t.id) ? 'outline outline-2 outline-ink' : 'opacity-50'))}
                    style={{ left: t.is_milestone ? x(p.e) + w / 2 - 10 : x(p.s), width: t.is_milestone ? undefined : wide, top: top + 8 }}
                  >
                    {!t.is_milestone && <span aria-hidden="true" className={cn('h-full rounded', late ? 'bg-danger' : 'bg-chart-1')} style={{ width: `${doneShare(t) * 100}%` }} />}
                    {t.can_edit && !t.is_milestone && (
                      <>
                        <span aria-hidden="true" className="absolute inset-y-0 left-0 w-2 cursor-ew-resize" {...handlers(t, 'start')} />
                        <span aria-hidden="true" className="absolute inset-y-0 right-0 w-2 cursor-ew-resize" {...handlers(t, 'end')} />
                      </>
                    )}
                    <span
                      aria-hidden="true" title="Drag to the task that has to wait for this one"
                      className="absolute left-full top-1 ml-1 hidden h-3 w-3 cursor-crosshair touch-none rounded-full border-2 border-primary bg-surface group-hover:block group-focus:block"
                      onPointerDown={(e) => { e.preventDefault(); e.stopPropagation(); e.currentTarget.setPointerCapture(e.pointerId); setLine({ from: t.id, ...spot(e) }); }}
                      onPointerMove={(e) => { e.stopPropagation(); if (line?.from === t.id) setLine({ from: t.id, ...spot(e) }); }}
                      onPointerCancel={() => setLine(null)}
                      onPointerUp={(e) => {
                        e.stopPropagation();
                        setLine(null);
                        const to = rows[Math.floor(spot(e).y / ROW)]?.task;
                        if (line?.from === t.id && to && to.id !== t.id) onLink(t, to);
                      }}
                    />
                  </div>
                  {drag?.id === t.id ? <span className="pointer-events-none absolute z-10 whitespace-nowrap rounded bg-ink px-2 py-0.5 text-xs text-white" style={{ left: x(p.s), top: top + 30 }}>{formatDay(p.s)} – {formatDay(p.e)}</span>
                    : late && <span aria-hidden="true" className="pointer-events-none absolute text-xs font-semibold text-danger-text" style={{ left: x(p.e) + w + 20, top: top + 10 }}>Overdue</span>}
                </div>
              );
            })}
            <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 w-0.5 bg-danger" style={{ left: x(today) + w / 2 }} />
          </div>
        </div>
      </div>
    </div>
  );
}
