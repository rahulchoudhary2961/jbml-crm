/**
 * The "My items" counters of leads and deals (CRM-21, CRM-32), after Bitrix24's counter panel. Each counter is one SQL
 * predicate on a record, used both to count records and to filter the list, so a chip's number is the list it opens.
 *
 *   incoming  an open incoming item (an enquiry, a payment): something arrived that nobody has dealt with
 *   current   shown as "Planned": an open to-do that is overdue or due within the company's window (15 minutes by default)
 *   overdue   an open to-do past its deadline
 *   today     an open to-do due later today (IST)
 *   pending   a to-do for later, or without a deadline
 *   idle      nothing open at all: no to-do, no incoming item
 *
 * A to-do is an open task linked to the record (Tasks module) or an open activity (CRM-31). Only records still being
 * worked count: leads in a stage marked "in work", deals that are open.
 */
export const COUNTER_IDS = ['incoming', 'current', 'overdue', 'today', 'pending', 'idle'] as const;
export type CounterId = (typeof COUNTER_IDS)[number];

/** Ids earlier versions used. "planned" meant "has a to-do for later", which is now "pending". */
export const COUNTER_ALIASES: Record<string, CounterId> = { planned: 'pending' };

const TODAY_END = `((date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') + interval '1 day') AT TIME ZONE 'Asia/Kolkata')`;
/** How soon counts as "due now", in minutes: the company's setting, 15 until it has one. Read once per statement. */
const WINDOW_MINUTES = `(SELECT COALESCE(max(planned_window_minutes), 15) FROM crm_settings)`;

/**
 * The predicates for records aliased `a` (leads as l, deals as d). They read the summary each record keeps of its open items
 * (migration 045: todo_deadlines, earliest first, todo_undated, incoming_count), so they need no joins and no nested security checks.
 */
export function counterSql(_entity: 'lead' | 'deal', a: string): Record<CounterId, string> {
  const working = _entity === 'lead' ? `${a}.status IN (SELECT s.code FROM lead_stages s WHERE s.semantic = 'open')` : `${a}.status = 'open'`;
  const first = `${a}.todo_deadlines[1]`;
  return {
    incoming: `${working} AND ${a}.incoming_count > 0`,
    current: `${working} AND ${first} <= now() + ${WINDOW_MINUTES} * interval '1 minute'`,
    overdue: `${working} AND ${first} < now()`,
    today: `${working} AND EXISTS (SELECT 1 FROM unnest(${a}.todo_deadlines) AS d WHERE d >= now() AND d < ${TODAY_END})`,
    pending: `${working} AND (${a}.todo_undated > 0 OR ${a}.todo_deadlines[cardinality(${a}.todo_deadlines)] >= now())`,
    idle: `${working} AND ${a}.incoming_count = 0 AND ${a}.todo_undated = 0 AND cardinality(${a}.todo_deadlines) = 0`,
  };
}

export function cleanCounter(v: string | undefined): CounterId | undefined {
  if (!v) return undefined;
  const id = COUNTER_ALIASES[v] ?? v;
  return (COUNTER_IDS as readonly string[]).includes(id) ? (id as CounterId) : undefined;
}

/**
 * The columns of the Activities view (CRM-33): a record sits under its earliest dated open to-do, in India time, weeks Monday to
 * Sunday. "This week" is after today until the end of Sunday, so on a Sunday it is empty. A record with no dated to-do is under "none"
 * (an open incoming item shows as a badge, not a column). Only records still being worked appear.
 */
export const BUCKET_IDS = ['overdue', 'today', 'this_week', 'next_week', 'later', 'none'] as const;
export type BucketId = (typeof BUCKET_IDS)[number];

const IST = `AT TIME ZONE 'Asia/Kolkata'`;
const NEXT_WEEK = `((date_trunc('week', now() ${IST}) + interval '7 days') ${IST})`;
const WEEK_AFTER = `((date_trunc('week', now() ${IST}) + interval '14 days') ${IST})`;

export function bucketSql(entity: 'lead' | 'deal', a: string): { predicates: Record<BucketId, string>; expr: string } {
  const working = entity === 'lead' ? `${a}.status IN (SELECT s.code FROM lead_stages s WHERE s.semantic = 'open')` : `${a}.status = 'open'`;
  const first = `${a}.todo_deadlines[1]`;
  const predicates: Record<BucketId, string> = {
    overdue: `${working} AND ${first} < now()`,
    today: `${working} AND ${first} >= now() AND ${first} < ${TODAY_END}`,
    this_week: `${working} AND ${first} >= ${TODAY_END} AND ${first} < ${NEXT_WEEK}`,
    next_week: `${working} AND ${first} >= ${NEXT_WEEK} AND ${first} < ${WEEK_AFTER}`,
    later: `${working} AND ${first} >= ${WEEK_AFTER}`,
    none: `${working} AND cardinality(${a}.todo_deadlines) = 0`,
  };
  // The same rules as one expression, for a column on each row; NULL for a record no longer being worked.
  const expr = `CASE WHEN NOT (${working}) THEN NULL WHEN cardinality(${a}.todo_deadlines) = 0 THEN 'none' WHEN ${first} < now() THEN 'overdue'
    WHEN ${first} < ${TODAY_END} THEN 'today' WHEN ${first} < ${NEXT_WEEK} THEN 'this_week' WHEN ${first} < ${WEEK_AFTER} THEN 'next_week' ELSE 'later' END`;
  return { predicates, expr };
}

export function cleanBucket(v: string | undefined): BucketId | undefined {
  return v && (BUCKET_IDS as readonly string[]).includes(v) ? (v as BucketId) : undefined;
}
