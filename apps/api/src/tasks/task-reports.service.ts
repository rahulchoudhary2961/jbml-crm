import { BadRequestException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { cleanDay, cleanId } from './task-fields.js';
import { IS_OVERDUE } from './task-list.js';
import type { Ctx } from './task-access.js';

type Period = { from?: string; to?: string; project_id?: string };
const IST = (col: string) => `(${col} AT TIME ZONE 'Asia/Kolkata')::date`;

/** Reports on tasks: time (TSK-11), on-time completion (TSK-12) and efficiency (TSK-19). Each counts the tasks this person can see. */
@Injectable()
export class TaskReportsService {
  constructor(private db: DatabaseService) {}

  private period(q: Period) {
    const from = cleanDay(q.from, 'from');
    const to = cleanDay(q.to, 'to');
    if (!from || !to) throw new BadRequestException('Choose the period');
    if (to < from) throw new BadRequestException('The period ends before it starts');
    return [from, to, cleanId(q.project_id, 'project_id')];
  }

  /** Time by person, by project and by task. A running timer counts when it stops, here as on the task. */
  async time(ctx: Ctx, q: Period) {
    const p = this.period(q);
    const from = `FROM task_time_entries e JOIN tasks t ON t.id = e.task_id LEFT JOIN projects pr ON pr.id = t.project_id
                  WHERE ${IST('e.started_at')} BETWEEN $1::date AND $2::date AND ($3::uuid IS NULL OR t.project_id = $3) AND e.ended_at IS NOT NULL`;
    return this.db.transaction(async (client) => ({
      total: (await client.query(`SELECT COALESCE(sum(e.seconds), 0)::int AS seconds ${from}`, p)).rows[0].seconds as number,
      people: (await client.query(`SELECT e.user_id, sum(e.seconds)::int AS seconds, count(DISTINCT t.id)::int AS tasks ${from} GROUP BY 1 ORDER BY 2 DESC`, p)).rows,
      projects: (await client.query(`SELECT t.project_id, pr.name AS project_name, sum(e.seconds)::int AS seconds, count(DISTINCT t.id)::int AS tasks ${from} GROUP BY 1, 2 ORDER BY 3 DESC`, p)).rows,
      tasks: (await client.query(`SELECT t.id, t.number, t.title, e.user_id, pr.name AS project_name, t.time_estimate_minutes, sum(e.seconds)::int AS seconds ${from} GROUP BY t.id, e.user_id, pr.name ORDER BY 7 DESC LIMIT 500`, p)).rows,
    }), ctx);
  }

  /** Tasks closed on time as a share of tasks due in the period, per person and department. A deadline still to come is not judged yet. */
  async onTime(ctx: Ctx, q: Period) {
    const p = this.period(q);
    const due = `WITH due AS (
      SELECT t.id, t.responsible_id, (t.status = 'done' AND t.completed_at <= t.deadline) AS on_time FROM tasks t
       WHERE ${IST('t.deadline')} BETWEEN $1::date AND $2::date AND ($3::uuid IS NULL OR t.project_id = $3) AND (t.status = 'done' OR t.deadline < now()))`;
    const sums = `count(*)::int AS due, count(*) FILTER (WHERE d.on_time)::int AS on_time, round(100.0 * count(*) FILTER (WHERE d.on_time) / NULLIF(count(*), 0))::int AS share`;
    return this.db.transaction(async (client) => ({
      total: (await client.query(`${due} SELECT ${sums} FROM due d`, p)).rows[0],
      people: (await client.query(`${due} SELECT d.responsible_id AS user_id, ${sums} FROM due d GROUP BY 1 ORDER BY 4, 2 DESC`, p)).rows,
      departments: (await client.query(`${due} SELECT dp.id AS department_id, dp.name, ${sums} FROM due d LEFT JOIN department_members m ON m.user_id = d.responsible_id LEFT JOIN departments dp ON dp.id = m.department_id GROUP BY 1, 2 ORDER BY 5, 2`, p)).rows,
    }), ctx);
  }

  /** The tasks a person had in work in the period, and whether each went over a deadline in it. */
  private work = `WITH work AS (
      SELECT t.id, t.number, t.title, t.status, t.deadline, t.completed_at, t.responsible_id, ${IS_OVERDUE} AS is_overdue,
             (EXISTS (SELECT 1 FROM task_overdues o WHERE o.task_id = t.id AND o.user_id = t.responsible_id AND ${IST('o.deadline')} BETWEEN $1::date AND $2::date)
               OR COALESCE(t.deadline < now() AND ${IST('t.deadline')} BETWEEN $1::date AND $2::date AND (t.status <> 'done' OR t.completed_at > t.deadline), false)) AS late
        FROM tasks t WHERE ${IST('t.created_at')} <= $2::date AND (t.completed_at IS NULL OR ${IST('t.completed_at')} >= $1::date) AND ($3::uuid IS NULL OR t.project_id = $3))`;

  /** Efficiency: the share of tasks in work that were not overdue in the period (TSK-19). */
  async efficiency(ctx: Ctx, q: Period) {
    const p = this.period(q);
    const r = await this.db.query(
      `${this.work} SELECT w.responsible_id AS user_id, count(*)::int AS tasks, count(*) FILTER (WHERE w.late)::int AS late, round(100.0 * count(*) FILTER (WHERE NOT w.late) / count(*))::int AS efficiency FROM work w GROUP BY 1 ORDER BY 4 DESC, 2 DESC`, p, ctx);
    return { people: r.rows };
  }

  /** The tasks behind one person's number. */
  async efficiencyTasks(ctx: Ctx, userId: string, q: Period) {
    const r = await this.db.query(`${this.work} SELECT * FROM work w WHERE w.responsible_id = $4 ORDER BY w.late DESC, w.number DESC`, [...this.period(q), cleanId(userId, 'The person')], ctx);
    return { tasks: r.rows };
  }
}
