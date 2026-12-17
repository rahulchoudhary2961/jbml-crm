import { randomUUID } from 'node:crypto';
import { BadRequestException, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service.js';
import { showDeleted } from '../common/recycle.js';
import { companyWide } from '../common/access.js';

export type LeadStage = {
  code: string;
  name: string;
  position: number;
  semantic: 'open' | 'won' | 'lost';
  required_fields: string[];
  is_system: boolean;
  /** A chip colour (CRM-27); null means the colour follows the stage kind. */
  color: string | null;
};

/** The colours a stage can have: the design system's chip tones. */
export const STAGE_COLORS = ['info', 'success', 'warning', 'danger', 'ai', 'neutral', 'amber'] as const;

/** Lead fields a stage may require before a lead enters it, and how they read in messages (CRM-24). */
export const REQUIRABLE_LEAD_FIELDS: Record<string, string> = {
  phone: 'phone number',
  email: 'email',
  source: 'source',
  company_name: 'company',
  title: 'designation',
  city: 'city',
  gstin: 'GSTIN',
  expected_value: 'expected value',
  owner_id: 'owner',
};
const MAX_STAGES = 20;

/** Required fields of a stage that this lead leaves empty. */
export function missingLeadFields(required: readonly string[] | null | undefined, lead: Record<string, unknown>): string[] {
  return (required ?? []).filter((f) => lead[f] === null || lead[f] === undefined || String(lead[f]).trim() === '' || (f === 'expected_value' && !Number(lead[f])));
}
export function leadRequiredMessage(missing: string[], stageName: string) {
  return `Fill in the ${missing.map((f) => REQUIRABLE_LEAD_FIELDS[f] ?? f).join(' and ')} before moving the lead to “${stageName}”.`;
}

/**
 * Each company's lead stages (CRM-24): named stages marked in work, won or lost, with required
 * fields. "New" always comes first and "Converted" last; both are fixed, so web forms, import and
 * conversion keep working however a company arranges the rest.
 */
@Injectable()
export class LeadStagesService {
  constructor(private db: DatabaseService) {}

  /** Stages in order, with how many leads sit in each. */
  async list(tenantId: string) {
    const r = await this.db.query(
      `SELECT s.code, s.name, s.position, s.semantic, s.required_fields, s.is_system, s.color,
              (SELECT count(*)::int FROM leads l WHERE l.status = s.code) AS lead_count
       FROM lead_stages s ORDER BY s.position`,
      [],
      { tenantId }
    );
    return { stages: r.rows, max_stages: MAX_STAGES, requirable: REQUIRABLE_LEAD_FIELDS };
  }

  /** Stages by code, read inside a transaction when one is open. */
  async byCode(tenantId: string, client?: PoolClient): Promise<Map<string, LeadStage>> {
    const sql = `SELECT code, name, position, semantic, required_fields, is_system, color FROM lead_stages ORDER BY position`;
    const rows = client ? (await client.query(sql)).rows : (await this.db.query(sql, [], { tenantId })).rows;
    return new Map(rows.map((s: LeadStage) => [s.code, s]));
  }

  /**
   * Replaces the whole stage list. Stages that still hold leads can only be removed with a
   * "move_to" stage for those leads, so no lead is ever left without a stage.
   */
  async save(ctx: { tenantId: string; userId?: string }, body: { stages?: unknown; move_to?: Record<string, string> }) {
    const incoming = Array.isArray(body?.stages) ? (body.stages as Record<string, unknown>[]) : null;
    if (!incoming || incoming.length < 2) throw new BadRequestException('Send the stages in order');
    if (incoming.length > MAX_STAGES) throw new BadRequestException(`A company can have at most ${MAX_STAGES} lead stages`);

    await this.db.transaction(async (client) => {
      // Leads in the recycle bin still sit in a stage: they move with the rest, or the stage could not be removed.
      await showDeleted(client);
      await companyWide(client);
      const existing = new Map<string, LeadStage>(
        (await client.query(`SELECT code, name, position, semantic, required_fields, is_system, color FROM lead_stages FOR UPDATE`)).rows.map((s: LeadStage) => [s.code, s])
      );
      const seen = new Set<string>();
      const names = new Set<string>();
      const next = incoming.map((raw, i) => {
        const name = typeof raw?.name === 'string' ? raw.name.trim() : '';
        if (!name) throw new BadRequestException('Every stage needs a name');
        if (name.length > 40) throw new BadRequestException('Keep stage names under 40 characters');
        if (names.has(name.toLowerCase())) throw new BadRequestException(`Two stages are called “${name}”`);
        names.add(name.toLowerCase());
        let code = typeof raw?.code === 'string' && raw.code ? raw.code : null;
        if (code && !existing.has(code)) throw new BadRequestException('One of the stages no longer exists. Reload and try again');
        if (code && seen.has(code)) throw new BadRequestException('A stage appears twice');
        const fixed = code ? existing.get(code)! : null;
        if (!code) code = `s_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
        seen.add(code);
        const semantic = fixed?.is_system ? fixed.semantic : raw?.semantic;
        if (semantic !== 'open' && semantic !== 'lost' && !(fixed?.is_system && semantic === 'won')) throw new BadRequestException(`“${name}” must be an “in work” or “lost” stage`);
        const req = Array.isArray(raw?.required_fields) ? raw.required_fields : [];
        if (req.some((f) => typeof f !== 'string' || !(f in REQUIRABLE_LEAD_FIELDS))) throw new BadRequestException('One of the required fields is not allowed');
        if (code === 'converted' && req.length) throw new BadRequestException('Converting asks for its own details, so “Converted” cannot require fields');
        const color = raw?.color === undefined || raw?.color === null || raw?.color === '' ? null : String(raw.color);
        if (color !== null && !(STAGE_COLORS as readonly string[]).includes(color)) throw new BadRequestException(`“${name}” has a colour that is not in the palette`);
        return { code, name, position: i + 1, semantic: semantic as string, required_fields: [...new Set(req as string[])], color, isNew: !fixed };
      });
      if (next[0].code !== 'new') throw new BadRequestException('“New” stays the first stage');
      if (next[next.length - 1].code !== 'converted') throw new BadRequestException('“Converted” stays the last stage');

      const removed = [...existing.keys()].filter((c) => !seen.has(c));
      if (removed.some((c) => existing.get(c)!.is_system)) throw new BadRequestException('“New” and “Converted” cannot be removed');
      for (const code of removed) {
        const n = (await client.query(`SELECT count(*)::int AS n FROM leads WHERE status = $1`, [code])).rows[0].n as number;
        if (n === 0) continue;
        const target = body?.move_to?.[code];
        const t = next.find((s) => s.code === target);
        if (!t || t.code === 'converted') {
          throw new BadRequestException(`${n} lead${n === 1 ? ' is' : 's are'} in “${existing.get(code)!.name}”. Choose a stage to move ${n === 1 ? 'it' : 'them'} to first.`);
        }
        await client.query(
          `WITH moved AS (UPDATE leads SET status = $2, lost_reason = CASE WHEN $3 THEN 'Stage was removed' END, status_updated_at = now(), updated_at = now()
                          WHERE status = $1 RETURNING id)
           INSERT INTO lead_activities (tenant_id, lead_id, activity_type, old_value, new_value, user_id, body)
           SELECT $4, id, 'status_change', $1, $2, $5, 'Stage was removed' FROM moved`,
          [code, t.code, t.semantic === 'lost', ctx.tenantId, ctx.userId ?? null]
        );
      }
      if (removed.length) await client.query(`DELETE FROM lead_stages WHERE code = ANY($1::text[])`, [removed]);

      // Names move through a temporary value first, so two stages can swap names.
      await client.query(`UPDATE lead_stages SET name = '~' || code WHERE code = ANY($1::text[])`, [next.filter((s) => !s.isNew).map((s) => s.code)]);
      for (const s of next) {
        if (s.isNew) {
          await client.query(
            `INSERT INTO lead_stages (tenant_id, code, name, position, semantic, required_fields, color) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [ctx.tenantId, s.code, s.name, s.position, s.semantic, s.required_fields, s.color]
          );
        } else {
          await client.query(
            `UPDATE lead_stages SET name = $2, position = $3, semantic = $4, required_fields = $5, color = $6 WHERE code = $1`,
            [s.code, s.name, s.position, s.semantic, s.required_fields, s.color]
          );
        }
      }
    }, ctx);
    return this.list(ctx.tenantId);
  }
}
