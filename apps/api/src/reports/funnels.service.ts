import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { requireCan } from '../common/access.js';
import { DatabaseService } from '../database/database.service.js';
import { optionalUuid, parsePeriod, type Period } from './period.js';

export type FunnelKind = 'leads' | 'deals';
export type FunnelMode = 'classic' | 'conversion';
type Who = { tenantId: string; userId: string };

export interface FunnelRow {
  id: string;
  name: string;
  position: number;
  count: number;
  value_in_paise: number;
}
export interface Funnel {
  kind: FunnelKind;
  mode: FunnelMode;
  period: { from: string; to: string };
  pipeline: { id: string; name: string } | null;
  stages: FunnelRow[];
  won: { count: number; value_in_paise: number };
  lost: { count: number; value_in_paise: number };
  /** All the records in this funnel, each counted once: what every share is worked out of. */
  total: number;
  /** Those of them that closed without ever being in an open stage, such as leads added already won or lost. */
  direct: number;
}

/**
 * The history of a record as the funnels read it, whatever the kind of record. Each source defines:
 *   recs   the records the asker may see (row-level security decides) and their value in paise
 *   stages the stages to report, in order (leads: code, deals: stage id as text); semantic is open, won or lost
 *   ent    every time a record entered a stage: (rec, at, code). The first row is the stage it was created in, which the
 *          "created" history line does not hold, so it is read from the record's first move (its "from"), or else from
 *          where the record sits now
 *   fin    every time a record was won or lost: (rec, at, sem). For leads these are the entries into a won or lost stage, so a
 *          lead added there counts too, when it was closed, or when it was added if that is later
 *   A lead's moves leave out the lines a merge brought from other leads. Where its status was changed without a line (a merge
 *   raised it, or it is old data), the missing entry is added: from the next move, or from when the status last changed.
 *   mark   times that end a stay in a stage without entering another (a deal won or lost stays on its stage)
 * Every source starts from the visible records, so a person with "own" scope sees only their own records' history.
 */
export const LEAD_SOURCE = `
  recs AS (
    SELECT id, 0::bigint AS value, owner_id, status, created_at, status_updated_at, converted_at
      FROM leads WHERE deleted_at IS NULL AND ($3::uuid IS NULL OR owner_id = $3)),
  stages AS (SELECT code, name, position, semantic FROM lead_stages),
  tr AS (
    SELECT a.lead_id AS rec, a.created_at AS at, a.old_value AS from_code, a.new_value AS to_code,
           lag(a.new_value) OVER w AS prev_code, row_number() OVER w AS n, lead(a.id) OVER w IS NULL AS last
      FROM lead_activities a JOIN recs r ON r.id = a.lead_id
     WHERE a.activity_type IN ('status_change', 'converted') AND a.new_value IS NOT NULL AND a.merged_from IS NULL
    WINDOW w AS (PARTITION BY a.lead_id ORDER BY a.created_at, a.id)),
  ent AS (
    SELECT r.id AS rec,
           CASE WHEN f.rec IS NULL AND s.semantic IN ('won', 'lost')
                THEN GREATEST(r.created_at, COALESCE(CASE s.semantic WHEN 'won' THEN r.converted_at END, r.status_updated_at))
                ELSE r.created_at END AS at,
           COALESCE(f.from_code, r.status) AS code
      FROM recs r LEFT JOIN tr f ON f.rec = r.id AND f.n = 1 LEFT JOIN stages s ON s.code = r.status
    UNION ALL SELECT rec, at, to_code FROM tr
    UNION ALL SELECT rec, at - interval '1 microsecond', from_code FROM tr WHERE n > 1 AND from_code <> prev_code
    UNION ALL
    SELECT r.id, GREATEST(t.at + interval '1 microsecond', r.status_updated_at), r.status
      FROM recs r JOIN tr t ON t.rec = r.id AND t.last WHERE t.to_code <> r.status),
  fin AS (SELECT e.rec, e.at, s.semantic AS sem FROM ent e JOIN stages s ON s.code = e.code WHERE s.semantic IN ('won', 'lost')),
  mark AS (SELECT NULL::uuid AS rec, NULL::timestamptz AS at WHERE false)`;

const DEAL_SOURCE = `
  recs AS (
    SELECT id, COALESCE(crm_deal_inr(value, currency, status, status_updated_at), 0)::bigint AS value, stage_id, status, created_at, status_updated_at
      FROM deals WHERE deleted_at IS NULL AND pipeline_id = $4 AND ($3::uuid IS NULL OR owner_id = $3)),
  stages AS (SELECT id::text AS code, name, position, 'open'::text AS semantic FROM pipeline_stages WHERE pipeline_id = $4),
  tr AS (
    SELECT a.deal_id AS rec, a.created_at AS at, a.old_value AS from_code, a.new_value AS to_code
      FROM deal_activities a JOIN recs r ON r.id = a.deal_id
     -- Lines of a deal that was merged into this one tell that deal's story (212).
     WHERE a.activity_type = 'stage_change' AND a.new_value IS NOT NULL AND a.merged_from IS NULL),
  first_tr AS (SELECT DISTINCT ON (rec) rec, from_code FROM tr ORDER BY rec, at),
  ent AS (
    SELECT r.id AS rec, r.created_at AS at, COALESCE(f.from_code, r.stage_id::text) AS code
      FROM recs r LEFT JOIN first_tr f ON f.rec = r.id
    UNION ALL SELECT rec, at, to_code FROM tr),
  fin AS (
    SELECT a.deal_id AS rec, a.created_at AS at, a.new_value AS sem
      FROM deal_activities a JOIN recs r ON r.id = a.deal_id
     WHERE a.activity_type = 'status_change' AND a.new_value IN ('won', 'lost') AND a.merged_from IS NULL
    UNION ALL
    -- Deals that were closed before their history was kept: one closing at the time the status last changed.
    SELECT r.id, COALESCE(r.status_updated_at, r.created_at), r.status FROM recs r
     WHERE r.status IN ('won', 'lost')
       AND NOT EXISTS (SELECT 1 FROM deal_activities a WHERE a.deal_id = r.id AND a.activity_type = 'status_change' AND a.merged_from IS NULL)),
  mark AS (SELECT rec, at FROM fin)`;

/**
 * Classic funnel: for each open stage, the records that were in it at some time in the period (they entered it before the
 * period ended and had not left it before the period began), counted once each, including the stage a record was created in.
 * A stay in a stage ends when the record moves to another stage or is won or lost. Won and Lost are the records won or lost
 * in the period; one that was won and then lost is in both.
 */
const CLASSIC_TAIL = `
  seq AS (SELECT rec, at, code, 0 AS k FROM ent UNION ALL SELECT rec, at, NULL::text, 1 FROM mark),
  st AS (
    SELECT rec, code, at AS s, LEAD(at) OVER (PARTITION BY rec ORDER BY at, k) AS en FROM seq),
  hit AS (SELECT DISTINCT rec, code FROM st WHERE code IS NOT NULL AND s < $2 AND (en IS NULL OR en > $1)),
  closed AS (SELECT DISTINCT rec, sem FROM fin WHERE at >= $1 AND at < $2),
  open_ent AS (SELECT e.rec, e.at FROM ent e JOIN stages s ON s.code = e.code AND s.semantic = 'open')
SELECT 'stage' AS row, s.code AS id, s.name, s.position, count(h.rec)::int AS n, COALESCE(sum(r.value), 0)::bigint AS value
  FROM stages s LEFT JOIN hit h ON h.code = s.code LEFT JOIN recs r ON r.id = h.rec
 WHERE s.semantic = 'open' GROUP BY s.code, s.name, s.position
UNION ALL
SELECT c.sem, NULL, NULL, NULL, count(*)::int, COALESCE(sum(r.value), 0)::bigint FROM closed c JOIN recs r ON r.id = c.rec GROUP BY c.sem
UNION ALL
SELECT 'total', NULL, NULL, NULL, count(*)::int, 0
  FROM (SELECT h.rec FROM hit h JOIN stages s ON s.code = h.code AND s.semantic = 'open' UNION SELECT rec FROM closed) x
UNION ALL
SELECT 'direct', NULL, NULL, NULL, count(DISTINCT c.rec)::int, 0
  FROM closed c WHERE NOT EXISTS (SELECT 1 FROM open_ent o WHERE o.rec = c.rec AND o.at < $2)`;

/**
 * Conversion funnel: the records won or lost in the period. A won one counts in every open stage, whichever it skipped on the way; a
 * lost one only in the open stages it had actually been in, so the chart shows where records are lost. The outcome is the record's FIRST closing: a record won and later lost counts, as won, up to
 * where it was won. A record lost and later won does not count at all. A record lost, reopened and lost again counts as
 * lost, at the last time. Won and Lost are the numbers of such records.
 */
const CONVERSION_TAIL = `
  per AS (
    SELECT rec, (array_agg(sem ORDER BY at))[1] AS first_sem,
           min(at) FILTER (WHERE sem = 'won') AS won_at, max(at) FILTER (WHERE sem = 'lost') AS lost_at
      FROM fin GROUP BY rec),
  outcome AS (
    SELECT rec, CASE first_sem WHEN 'won' THEN 'won' ELSE 'lost' END AS sem, CASE first_sem WHEN 'won' THEN won_at ELSE lost_at END AS at
      FROM per WHERE NOT (first_sem = 'lost' AND won_at IS NOT NULL)),
  counted AS (
    SELECT o.rec, o.sem, max(s.position) AS reach, array_agg(s.code) AS passed
      FROM outcome o LEFT JOIN ent e ON e.rec = o.rec AND e.at <= o.at LEFT JOIN stages s ON s.code = e.code AND s.semantic = 'open'
     WHERE o.at >= $1 AND o.at < $2 GROUP BY o.rec, o.sem)
SELECT 'stage' AS row, s.code AS id, s.name, s.position, count(c.rec)::int AS n, COALESCE(sum(r.value), 0)::bigint AS value
  FROM stages s LEFT JOIN counted c ON c.reach IS NOT NULL AND (c.sem = 'won' OR s.code = ANY (c.passed)) LEFT JOIN recs r ON r.id = c.rec
 WHERE s.semantic = 'open' GROUP BY s.code, s.name, s.position
UNION ALL
SELECT c.sem, NULL, NULL, NULL, count(*)::int, COALESCE(sum(r.value), 0)::bigint FROM counted c JOIN recs r ON r.id = c.rec GROUP BY c.sem
UNION ALL
SELECT 'total', NULL, NULL, NULL, count(*)::int, 0 FROM counted
UNION ALL
SELECT 'direct', NULL, NULL, NULL, count(*)::int, 0 FROM counted WHERE reach IS NULL`;

/** Funnel reports (CRM-43), computed from the same history the timelines show, as the asking person sees it. */
@Injectable()
export class FunnelsService {
  constructor(private db: DatabaseService) {}

  async funnel(
    who: Who,
    q: { kind?: string; mode?: string; from?: string; to?: string; owner_id?: string; pipeline_id?: string },
    now: Date = new Date()
  ): Promise<Funnel> {
    const kind = q.kind === 'deals' ? 'deals' : q.kind === 'leads' || !q.kind ? 'leads' : null;
    if (!kind) throw new BadRequestException('kind must be leads or deals');
    const mode: FunnelMode | null = q.mode === 'conversion' ? 'conversion' : q.mode === 'classic' || !q.mode ? 'classic' : null;
    if (!mode) throw new BadRequestException('mode must be classic or conversion');
    const period = parsePeriod(q.from, q.to, now);
    const owner = optionalUuid(q.owner_id, 'owner_id');
    await requireCan(this.db, who, kind === 'leads' ? 'lead' : 'deal', 'read', `You do not have permission to see ${kind} reports`);

    let pipeline: { id: string; name: string } | null = null;
    if (kind === 'deals') {
      const wanted = optionalUuid(q.pipeline_id, 'pipeline_id');
      const p = await this.db.query(
        `SELECT id, name FROM pipelines WHERE ($1::uuid IS NULL OR id = $1) ORDER BY is_default DESC, created_at LIMIT 1`,
        [wanted],
        who
      );
      if (!p.rows[0]) {
        if (wanted) throw new NotFoundException('Pipeline not found');
        return this.empty(kind, mode, period);
      }
      pipeline = p.rows[0];
    }
    return this.run(who, kind, mode, period, owner, pipeline);
  }

  private empty(kind: FunnelKind, mode: FunnelMode, period: Period): Funnel {
    return { kind, mode, period: { from: period.from, to: period.to }, pipeline: null, stages: [], won: { count: 0, value_in_paise: 0 }, lost: { count: 0, value_in_paise: 0 }, total: 0, direct: 0 };
  }

  private async run(who: Who, kind: FunnelKind, mode: FunnelMode, period: Period, owner: string | null, pipeline: { id: string; name: string } | null): Promise<Funnel> {
    const source = kind === 'leads' ? LEAD_SOURCE : DEAL_SOURCE;
    const tail = mode === 'classic' ? CLASSIC_TAIL : CONVERSION_TAIL;
    // $4 (the pipeline) is only in the deal source; a parameter nothing uses would be an error for PostgreSQL to type.
    const params: unknown[] = [period.fromTs, period.toTs, owner];
    if (kind === 'deals') params.push(pipeline!.id);
    const sql = `WITH ${source},\n${tail}`;
    const rows = (await this.db.query(sql, params, { tenantId: who.tenantId, userId: who.userId })).rows as {
      row: string; id: string | null; name: string | null; position: number | null; n: number; value: number;
    }[];
    const stages = rows
      .filter((r) => r.row === 'stage')
      .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
      .map((r) => ({ id: r.id!, name: r.name!, position: r.position!, count: r.n, value_in_paise: kind === 'deals' ? Number(r.value) : 0 }));
    const pick = (k: string) => {
      const r = rows.find((x) => x.row === k);
      return { count: r?.n ?? 0, value_in_paise: kind === 'deals' ? Number(r?.value ?? 0) : 0 };
    };
    return { kind, mode, period: { from: period.from, to: period.to }, pipeline, stages, won: pick('won'), lost: pick('lost'), total: pick('total').count, direct: pick('direct').count };
  }
}
