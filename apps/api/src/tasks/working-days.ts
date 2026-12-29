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
