import { BadRequestException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { addDays } from '../automation/timing.js';
import type { Ctx } from './task-access.js';
import type { TasksService } from './tasks.service.js';

export const LINK_KINDS = ['finish_start', 'start_start', 'finish_finish', 'start_finish'] as const;
export type LinkKind = (typeof LINK_KINDS)[number];
type Dates = { plan_start: string | null; plan_end: string | null };
const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
const both = (d: Dates): { s: string; e: string } | null => {
  const s = d.plan_start ?? d.plan_end;
  const e = d.plan_end ?? d.plan_start;
  return s && e ? { s, e } : null;
};

/** How many days a task must move later to keep to one link; 0 when it already does. */
export function lateBy(kind: LinkKind, before: Dates, task: Dates): number {
  const p = both(before);
  const t = both(task);
  if (!p || !t) return 0;
  const gap = { finish_start: days(t.s, addDays(p.e, 1)), start_start: days(t.s, p.s), finish_finish: days(t.e, p.e), start_finish: days(t.e, p.s) }[kind];
  return Math.max(0, gap);
}

/**
 * Moves the tasks that depend on one whose planned dates have changed, and the ones after them (TSK-09). Each moves by as many days as
 * the end it hangs on, so the distance between them stays; and never to before what its other links allow. Deadlines are not touched.
 * `before` is the task as it was. Runs company-wide: links reach into tasks the person may not change.
 */
export async function shiftDependents(tasks: TasksService, client: PoolClient, ctx: Ctx, before: Record<string, any>) {
  const now = (await client.query(`SELECT id, plan_start, plan_end FROM tasks WHERE id = $1`, [before.id])).rows[0];
  // The task itself keeps to what it waits for.
  const mine = await client.query(`SELECT d.kind, t.number, t.title, t.plan_start, t.plan_end FROM task_dependencies d JOIN tasks t ON t.id = d.predecessor_id WHERE d.successor_id = $1`, [before.id]);
  for (const p of mine.rows) {
    if (lateBy(p.kind, p, now) > 0) throw new BadRequestException(`These dates are too early: the task depends on #${p.number} “${p.title}”. Move that one first or remove the link.`);
  }
  const net = await client.query(
    `WITH RECURSIVE down AS (SELECT $1::uuid AS id UNION SELECT d.successor_id FROM down JOIN task_dependencies d ON d.predecessor_id = down.id)
     SELECT d.predecessor_id, d.successor_id, d.kind FROM task_dependencies d WHERE d.successor_id IN (SELECT id FROM down)`,
    [before.id]
  );
  const links = net.rows as { predecessor_id: string; successor_id: string; kind: LinkKind }[];
  const ids = [...new Set(links.flatMap((l) => [l.predecessor_id, l.successor_id]))];
  if (!ids.length) return;
  const rows = new Map<string, Record<string, any>>((await client.query(`SELECT * FROM tasks WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`, [ids])).rows.map((r) => [r.id as string, r]));
  /** How far the start and the end of each task moved. */
  const moved = new Map<string, { s: number; e: number }>();
  const a = both(before as Dates);
  const b = both(now);
  if (!a || !b) return;
  moved.set(before.id, { s: days(a.s, b.s), e: days(a.e, b.e) });
  const reach = new Set(links.map((l) => l.successor_id));
  // Each task after everything it waits for, so it moves once.
  const order: string[] = [];
  const seen = new Set<string>([before.id]);
  const visit = (id: string) => {
    if (seen.has(id) || !reach.has(id)) return;
    seen.add(id);
    for (const l of links) if (l.successor_id === id) visit(l.predecessor_id);
    order.push(id);
  };
  reach.forEach(visit);
  for (const id of order) {
    const t = rows.get(id);
    const at = t && both(t as Dates);
    if (!t || !at) continue;
    const inbound = links.filter((l) => l.successor_id === id);
    const pulls = inbound.filter((l) => moved.has(l.predecessor_id)).map((l) => moved.get(l.predecessor_id)![l.kind.startsWith('finish') ? 'e' : 's']);
    let by = pulls.length ? Math.max(...pulls) : 0;
    const place = (n: number): Dates => ({ plan_start: t.plan_start && addDays(t.plan_start, n), plan_end: t.plan_end && addDays(t.plan_end, n) });
    for (const l of inbound) {
      const p = rows.get(l.predecessor_id);
      if (p) by += lateBy(l.kind, p as Dates, place(by));
    }
    if (!by) continue;
    const next = place(by);
    await tasks.write(client, ctx, t, next as Record<string, unknown>);
    Object.assign(t, next);
    moved.set(id, { s: by, e: by });
  }
}
