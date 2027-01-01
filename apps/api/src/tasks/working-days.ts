import { companyTime } from '../automation/company-time.js';
import { addDays, istParts, istToUtc } from '../automation/timing.js';
import type { Q } from './task-access.js';

type Time = Awaited<ReturnType<typeof companyTime>>;
export const isWorking = (date: string, t: Time) => {
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay() || 7;
  return t.schedule.days.includes(dow) && !t.daysOff.has(date);
};
/** The first working day on or after a date, in India. A company with no working day in the next year keeps the date. */
export function workingDayFrom(date: string, t: Time): string {
  for (let d = date, i = 0; i < 366; i++, d = addDays(d, 1)) if (isWorking(d, t)) return d;
  return date;
}
/** The same clock time on the next working day, when the moment falls on a day off (TSK-13, "skip weekends"). */
export async function nextWorkingDay(client: Q, iso: string): Promise<string> {
  const p = istParts(new Date(iso));
  const day = workingDayFrom(p.date, await companyTime(client));
  return day === p.date ? iso : istToUtc(day, p.time).toISOString();
}
/** The end of the working day, this many working days from now. */
export async function inWorkingDays(client: Q, days: number, from = new Date()): Promise<string> {
  const t = await companyTime(client);
  let d = istParts(from).date;
  for (let i = 0; i < days; i++) d = workingDayFrom(addDays(d, 1), t);
  return istToUtc(d, t.schedule.end).toISOString();
}

/** The last working day on or before a date, but not before `from`: with none left, `from` itself. */
export function workingDayUntil(date: string, from: string, t: Time): string {
  for (let d = date; d > from; d = addDays(d, -1)) if (isWorking(d, t)) return d;
  return from;
}
/** The quick choices for a deadline (25441190), each at the end of the working day: today, tomorrow, late this week, in a week, late this month; and the last working day of next week and of the week after it. */
export async function deadlinePresets(client: Q, now = new Date()) {
  const t = await companyTime(client);
  const today = istParts(now).date;
  const dow = new Date(`${today}T00:00:00Z`).getUTCDay() || 7;
  const sunday = addDays(today, 7 - dow);
  const [y, m] = today.split('-').map(Number);
  const month = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  // Once the working day is over, "today" means the end of the day itself.
  const at = (d: string) => (d === today && istToUtc(d, t.schedule.end) <= now ? istToUtc(d, '23:59') : istToUtc(d, t.schedule.end)).toISOString();
  return { today: at(today), tomorrow: at(addDays(today, 1)), this_week: at(workingDayUntil(sunday, today, t)), in_a_week: at(addDays(today, 7)), next_week: at(workingDayUntil(addDays(sunday, 7), addDays(sunday, 1), t)), two_weeks: at(workingDayUntil(addDays(sunday, 14), addDays(sunday, 8), t)), this_month: at(workingDayUntil(month, today, t)) };
}
