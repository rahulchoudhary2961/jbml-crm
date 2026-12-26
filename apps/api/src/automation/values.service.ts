import { BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { requireRight } from '../common/access.js';
import { VALUE_COLS, VALUE_TYPES, VISIBILITIES, cleanValue, peopleIn, sayValue, type CompanyValue, type ValueType, type Visibility } from './company-values.js';
import type { Q } from './records.js';

type Ctx = { tenantId: string; userId: string };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Variables and constants one company can keep (the "limit reached" state). */
export const VALUES_LIMIT = 200;

/**
 * The company's variables and constants (CRM-44, CRM-46): one list for all rules and workflows. Seeing it needs the "Manage automation
 * rules" right for something; changing one needs it for everything the value can be used in (also a policy in the database, 190).
 */
@Injectable()
export class AutomationValuesService {
  constructor(private db: DatabaseService) {}

  private async rows(ctx: Ctx, id: string | null = null) {
    return this.db.transaction(async (c) => {
      const rows = (await c.query(
        `SELECT ${VALUE_COLS}, description, updated_at, (SELECT t.name FROM crm_record_types t WHERE t.id = v.record_type_id) AS record_type_name,
                (SELECT COALESCE(m.full_name, m.email) FROM tenant_members() m WHERE m.id = v.updated_by) AS updated_by_name,
                crm_automation_value_allowed(visibility, record_type_id) AS can_edit
           FROM automation_values v WHERE $1::uuid IS NULL OR id = $1 ORDER BY lower(name)`,
        [id]
      )).rows as (CompanyValue & { description: string | null; can_edit: boolean; record_type_name: string | null; updated_by_name: string | null; updated_at: Date })[];
      const people = await peopleIn(c, rows);
      const used = await this.uses(c, rows.map((r) => r.id));
      return rows.map((r) => ({ ...r, value_text: sayValue(r, people), used_in: used.get(r.id) ?? [] }));
    }, ctx);
  }

  /** The names of the rules and workflows that use each of these. */
  private async uses(c: Q, ids: string[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    if (!ids.length) return out;
    const r = await c.query(
      `SELECT v.id::text AS id, u.name FROM unnest($1::uuid[]) AS v(id) JOIN (
         SELECT name, settings::text || conditions::text AS body FROM automation_rules
         UNION ALL SELECT 'Workflow: ' || name, steps::text || states::text || start_conditions::text FROM workflow_definitions WHERE deleted_at IS NULL
       ) u ON position(v.id::text IN lower(u.body)) > 0 ORDER BY u.name`,
      [ids]
    );
    for (const x of r.rows) out.set(x.id, [...(out.get(x.id) ?? []), x.name]);
    return out;
  }

  async list(ctx: Ctx) {
    await requireRight(this.db, ctx, 'automation', 'see variables and constants');
    return { items: await this.rows(ctx), limit: VALUES_LIMIT };
  }

  private words(body: Record<string, unknown>) {
    const name = String((body.name as string | undefined) ?? '').trim();
    if (!name || name.length > 100) throw new BadRequestException('Give it a name (1 to 100 characters)');
    if (/[{}]/.test(name)) throw new BadRequestException('A name cannot have { or } in it');
    const description = String((body.description as string | null | undefined) ?? '').trim();
    if (description.length > 1000) throw new BadRequestException('The description is at most 1,000 characters');
    return { name, description: description || null };
  }

  private async value(ctx: Ctx, type: ValueType, multiple: boolean, raw: unknown) {
    let v: unknown;
    try {
      v = cleanValue(type, multiple, raw);
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
    if (type === 'person' && v) {
      const ids = [v].flat() as string[];
      const here = (await this.db.query(`SELECT id FROM tenant_members() WHERE id = ANY($1::uuid[]) AND status = 'active'`, [ids], ctx)).rows;
      if (ids.some((id) => !here.some((h) => h.id === id))) throw new BadRequestException('Choose people who are active in this company');
    }
    return JSON.stringify(v ?? null);
  }

  private explain(err: any): never {
    if (err?.code === '23505') throw new ConflictException('There is already one with this name');
    if (err?.code === '42501') throw new ForbiddenException('Changing this needs the right to manage automation for everything it can be used in');
    throw err;
  }

  async create(ctx: Ctx, body: Record<string, unknown>) {
    const kind = body.kind === 'constant' ? 'constant' : body.kind === 'variable' ? 'variable' : null;
    if (!kind) throw new BadRequestException('Choose a variable or a constant');
    const type = body.type as ValueType;
    if (!VALUE_TYPES.includes(type)) throw new BadRequestException('Choose a type');
    const visibility = body.visibility as Visibility;
    if (!VISIBILITIES.includes(visibility)) throw new BadRequestException('Choose where it can be used');
    const typeId = visibility === 'item' ? String((body.record_type_id as string | undefined) ?? '') : null;
    if (typeId !== null && (!UUID.test(typeId) || !(await this.db.query(`SELECT 1 FROM crm_record_types WHERE id = $1`, [typeId], ctx)).rows.length)) throw new BadRequestException('Choose a record type');
    const { name, description } = this.words(body);
    if (!(await this.db.query(`SELECT crm_automation_value_allowed($1, $2::uuid) AS ok`, [visibility, typeId], ctx)).rows[0].ok) {
      throw new ForbiddenException(`You do not have permission to add a ${kind} for ${visibility === 'everywhere' || visibility === 'crm' ? 'all of the CRM: choose one kind of record' : 'that kind of record'}`);
    }
    const value = await this.value(ctx, type, body.multiple === true, body.value);
    const id = await this.db.transaction(async (c) => {
      await c.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`automation-values:${ctx.tenantId}`]);
      const n = (await c.query(`SELECT count(*)::int AS n FROM automation_values`)).rows[0].n as number;
      if (n >= VALUES_LIMIT) throw new HttpException({ statusCode: 402, limit: true, message: `A company can keep up to ${VALUES_LIMIT} variables and constants. Delete one to add another.` }, HttpStatus.PAYMENT_REQUIRED);
      return (await c.query(
        `INSERT INTO automation_values (tenant_id, kind, name, type, multiple, value, visibility, record_type_id, description, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $10) RETURNING id`,
        [ctx.tenantId, kind, name, type, body.multiple === true, value, visibility, typeId, description, ctx.userId]
      )).rows[0].id as string;
    }, ctx).catch((err) => this.explain(err));
    return (await this.rows(ctx, id))[0];
  }

  private async get(ctx: Ctx, id: string) {
    const row = UUID.test(id) ? (await this.rows(ctx, id))[0] : undefined;
    if (!row) throw new NotFoundException('That variable or constant was not found');
    if (!row.can_edit) throw new ForbiddenException('Changing this needs the right to manage automation for everything it can be used in');
    return row;
  }

  /** Name, value and description. What rules were built on (type, multiple, visibility) stays: sent differently, it is refused. */
  async update(ctx: Ctx, id: string, body: Record<string, unknown>) {
    const row = await this.get(ctx, id);
    for (const k of ['kind', 'type', 'multiple', 'visibility', 'record_type_id'] as const) {
      if (body[k] !== undefined && (body[k] ?? null) !== (row[k] ?? null)) throw new BadRequestException('The type, multiple and visibility cannot be changed. Make a new one instead.');
    }
    const { name, description } = this.words({ name: row.name, description: row.description, ...body });
    // Without a value sent, the value stays: a rule may be changing it right now.
    const value = 'value' in body ? await this.value(ctx, row.type, row.multiple, body.value) : null;
    const r = await this.db.query(
      `UPDATE automation_values SET name = $2, description = $3, value = COALESCE($4::jsonb, value), updated_by = $5, updated_at = now() WHERE id = $1`, [id, name, description, value, ctx.userId], ctx
    ).catch((err) => this.explain(err));
    if (!r.rowCount) throw new NotFoundException('That variable or constant was not found');
    return (await this.rows(ctx, id))[0];
  }

  /** Not while a rule or a workflow uses it: it would then read as empty. */
  async remove(ctx: Ctx, id: string) {
    const row = await this.get(ctx, id);
    const used = row.used_in;
    if (used.length) throw new ConflictException(`“${row.name}” is used in ${used.slice(0, 5).join(', ')}${used.length > 5 ? ` and ${used.length - 5} more` : ''}. Take it out there first.`);
    await this.db.query(`DELETE FROM automation_values WHERE id = $1`, [id], ctx);
    return { deleted: true };
  }
}
