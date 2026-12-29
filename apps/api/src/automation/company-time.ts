import type { Q } from './records.js';
import { DEFAULT_SCHEDULE, type Schedule } from './timing.js';

// A file of its own: tasks count in working days too, and the engine itself needs the tasks.
export type CompanyTime = { schedule: Schedule; daysOff: Set<string> };

export async function companyTime(q: Q): Promise<CompanyTime> {
  const s = (await q.query(`SELECT days, to_char(start_time, 'HH24:MI') AS start, to_char(end_time, 'HH24:MI') AS "end" FROM crm_work_schedule`)).rows[0];
  const off = (await q.query(`SELECT day::text AS day FROM crm_days_off`)).rows.map((r) => r.day as string);
  return { schedule: s ? { days: s.days.map(Number), start: s.start, end: s.end } : DEFAULT_SCHEDULE, daysOff: new Set(off) };
}
