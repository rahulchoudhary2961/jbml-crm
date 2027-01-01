import { randomBytes } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { showDeleted } from '../common/recycle.js';
import { companyWide } from '../common/access.js';

/** The kinds of record a company can add fields to, and the table each one lives in (ADM-13). */
export const ENTITIES = { lead: 'leads', deal: 'deals', contact: 'contacts', company: 'companies', quote: 'invoices', invoice: 'invoices', product: 'products', task: 'tasks' } as const;
export type Entity = keyof typeof ENTITIES;
/** A company's own record type (CRM-47): its fields are kept under 'type:<record type id>' and its values on crm_items. */
export type ItemEntity = `type:${string}`;
export type AnyEntity = Entity | ItemEntity;
const TYPE_ENTITY = /^type:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const isEntity = (e: unknown): e is AnyEntity => typeof e === 'string' && (e in ENTITIES || TYPE_ENTITY.test(e));
/** The table that holds the values of a kind of record's fields. */
export const tableOf = (e: AnyEntity): string => (TYPE_ENTITY.test(e) ? 'crm_items' : ENTITIES[e as Entity]);
/** What a link-to-record field can point at. */
export const RECORD_TARGETS = { contact: 'contacts', company: 'companies', deal: 'deals', lead: 'leads' } as const;
export const FIELD_TYPES = ['text', 'number', 'money', 'date', 'datetime', 'boolean', 'list', 'multilist', 'person', 'record', 'address', 'url'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];
export const MAX_FIELDS = 50;
const MAX_OPTIONS = 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type FieldOption = { code: string; label: string };
export type FieldDef = {
  id: string;
  entity: AnyEntity;
  code: string;
  label: string;
  type: FieldType;
  options: FieldOption[];
  config: { target?: keyof typeof RECORD_TARGETS };
  required_stages: string[];
  visible_to: string[] | null;
  tooltip: string | null;
  position: number;
};
type Q = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };
type Who = { tenantId: string; userId?: string };

const isEmpty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
const asText = (v: unknown, what: string, max: number) => {
  if (typeof v !== 'string' && typeof v !== 'number') throw new BadRequestException(`${what} must be text`);
  const s = String(v).trim();
  if (s.length > max) throw new BadRequestException(`${what} is too long (at most ${max} characters)`);
  return s;
};

/** A field open to more people than another: copying a private value into it would reveal the value. */
export const opensWiderThan = (target: Pick<FieldDef, 'visible_to'>, source: Pick<FieldDef, 'visible_to'>) =>
  !!source.visible_to && (!target.visible_to || target.visible_to.some((u) => !source.visible_to!.includes(u)));

/** Whether this person may see and edit a field; a field with no list is open to everyone. */
export const canSee = (def: Pick<FieldDef, 'visible_to'>, userId?: string) => !def.visible_to || (!!userId && def.visible_to.includes(userId));

/** The labels of fields that must be filled at this stage (or on every save) and are not. Fields the person cannot see are not asked for. */
export function requiredLabels(defs: FieldDef[], custom: Record<string, unknown> | null | undefined, stageKey: string | null | undefined, userId?: string): string[] {
  return requiredFields(defs, custom, stageKey, userId).map((d) => d.label);
}

/** The same, as the fields themselves. */
export function requiredFields(defs: FieldDef[], custom: Record<string, unknown> | null | undefined, stageKey: string | null | undefined, userId?: string): FieldDef[] {
  return defs
    .filter((d) => canSee(d, userId) && (d.required_stages.includes('*') || (!!stageKey && d.required_stages.includes(stageKey))))
    .filter((d) => isEmpty(custom?.[d.code]) || (d.type === 'boolean' && custom?.[d.code] === undefined));
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** A date as people in India write it in a sheet: 31-12-2026, 31/12/26, 31 Dec 2026, 31-Dec-26, with a time after it or not. */
export function writtenDate(s: string): { date: string; time: string | null } | null {
  const m = /^(\d{1,2})[-/. ](\d{1,2}|[A-Za-z]{3,9})[-/. ](\d{4}|\d{2})(?:,? +(\d{1,2}):(\d{2})(?::\d{2})?(?: *IST)?)?$/.exec(s.trim());
  if (!m) return null;
  const month = /^\d/.test(m[2]) ? Number(m[2]) : MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1;
  if (!month) return null;
  const year = m[3].length === 2 ? `20${m[3]}` : m[3];
  const date = `${year}-${String(month).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  // 31 Feb is not a date.
  if (Number.isNaN(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) return null;
  return { date, time: m[4] ? `${m[4].padStart(2, '0')}:${m[5]}` : null };
}

/**
 * Custom fields (ADM-13): defining them, checking what is saved in them, and hiding the ones a person
 * may not see. Values are stored in each record's `custom` column by field code.
 */
@Injectable()
export class CustomFieldsService {
  constructor(private db: DatabaseService) {}

  private tq(tenantId: string): Q {
    return { query: (sql, params = []) => this.db.query(sql, params as any[], { tenantId }) };
  }

  /** Every field of one kind of record, in order. Pass `q` to read inside a transaction. */
  async defs(tenantId: string, entity: AnyEntity, q?: Q): Promise<FieldDef[]> {
    const r = await (q ?? this.tq(tenantId)).query(
      `SELECT id, entity, code, label, type, options, config, required_stages, visible_to, tooltip, position
       FROM custom_fields WHERE entity = $1 ORDER BY position, created_at`,
      [entity]
    );
    return r.rows;
  }

  /** Fields people can see on forms: those open to everyone or to them. Admins managing fields pass manage to see all. */
  async list(ctx: Who, entity?: string, manage = false) {
    if (entity !== undefined && !isEntity(entity)) throw new BadRequestException('Unknown kind of record');
    const rows = (
      // As the person: a guest of a project is given the fields of tasks alone.
      await this.db.query(
        `SELECT id, entity, code, label, type, options, config, required_stages, visible_to, tooltip, position
         FROM custom_fields WHERE ($1::text IS NULL OR entity = $1) ORDER BY entity, position, created_at`,
        [entity ?? null],
        { tenantId: ctx.tenantId, userId: ctx.userId }
      )
    ).rows as FieldDef[];
    return { fields: manage ? rows : rows.filter((d) => canSee(d, ctx.userId)), types: FIELD_TYPES, max_fields: MAX_FIELDS, max_options: MAX_OPTIONS };
  }

  /** Field codes that only some people may see, and who, for hiding them from replies. */
  async restricted(tenantId: string): Promise<Map<string, Set<string>>> {
    const r = await this.tq(tenantId).query(`SELECT code, visible_to FROM custom_fields WHERE visible_to IS NOT NULL`);
    return new Map(r.rows.map((x: { code: string; visible_to: string[] }) => [x.code, new Set(x.visible_to)]));
  }

  private async assertMembers(tenantId: string, ids: string[]) {
    if (!ids.length) return;
    const r = await this.tq(tenantId).query(`SELECT id FROM tenant_members() WHERE status = 'active' AND id = ANY($1::uuid[])`, [ids]);
    if (r.rows.length !== new Set(ids).size) throw new BadRequestException('Everyone chosen to see the field must be an active member of this company');
  }

  private cleanOptions(raw: unknown, existing: FieldOption[] = []): FieldOption[] {
    if (!Array.isArray(raw) || raw.length === 0) throw new BadRequestException('A list field needs at least one choice');
    if (raw.length > MAX_OPTIONS) throw new BadRequestException(`A list field can have at most ${MAX_OPTIONS} choices`);
    const known = new Map(existing.map((o) => [o.code, o]));
    const seen = new Set<string>();
    return raw.map((o) => {
      const item = typeof o === 'string' ? { label: o } : (o as { code?: string; label?: unknown });
      const label = asText(item?.label ?? '', 'A choice', 60);
      if (!label) throw new BadRequestException('Every choice needs a name');
      if (seen.has(label.toLowerCase())) throw new BadRequestException(`“${label}” is in the list twice`);
      seen.add(label.toLowerCase());
      const code = item?.code && known.has(item.code) ? item.code : `o_${randomBytes(4).toString('hex')}`;
      return { code, label };
    });
  }

  private async cleanRequired(tenantId: string, entity: AnyEntity, raw: unknown): Promise<string[]> {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw) || raw.some((s) => typeof s !== 'string')) throw new BadRequestException('Required stages must be a list');
    const keys = [...new Set(raw as string[])];
    if (keys.includes('*')) return ['*'];
    if (!keys.length) return [];
    if (entity === 'lead') {
      const codes = (await this.tq(tenantId).query(`SELECT code FROM lead_stages WHERE code = ANY($1::text[])`, [keys])).rows.map((r: { code: string }) => r.code);
      if (codes.length !== keys.length) throw new BadRequestException('One of the stages no longer exists');
    } else if (TYPE_ENTITY.test(entity)) {
      // A record type's own stages (CRM-47).
      if (keys.some((k) => !UUID.test(k))) throw new BadRequestException('One of the stages is not valid');
      const found = (await this.tq(tenantId).query(`SELECT id FROM crm_record_type_stages WHERE record_type_id = $1 AND id = ANY($2::uuid[])`, [entity.slice(5), keys])).rows.length;
      if (found !== keys.length) throw new BadRequestException('One of the stages no longer exists');
    } else if (entity === 'deal') {
      if (keys.some((k) => !UUID.test(k))) throw new BadRequestException('One of the stages is not valid');
    } else if (entity === 'quote' || entity === 'invoice') {
      if (keys.some((k) => !UUID.test(k))) throw new BadRequestException('One of the stages is not valid');
      const found = (await this.tq(tenantId).query(`SELECT id FROM document_stages WHERE kind = $1 AND id = ANY($2::uuid[])`, [entity, keys])).rows.length;
      if (found !== keys.length) throw new BadRequestException('One of the stages no longer exists');
    } else {
      throw new BadRequestException('This kind of record has no stages: choose “on every save”');
    }
    return keys;
  }

  async create(ctx: Who, body: Record<string, unknown>) {
    const entity = body?.entity as AnyEntity;
    if (!isEntity(entity)) throw new BadRequestException('Choose the kind of record the field is for');
    const label = asText(body?.label ?? '', 'The name', 60);
    if (!label) throw new BadRequestException('The field needs a name');
    const type = body?.type as FieldType;
    if (!(FIELD_TYPES as readonly string[]).includes(type)) throw new BadRequestException('Choose a field type');
    const options = type === 'list' || type === 'multilist' ? this.cleanOptions(body?.options) : [];
    const config: FieldDef['config'] = {};
    if (type === 'record') {
      const target = (body?.config as { target?: string } | undefined)?.target;
      if (!target || !(target in RECORD_TARGETS)) throw new BadRequestException('Choose what kind of record the field links to');
      config.target = target as keyof typeof RECORD_TARGETS;
    }
    const required = await this.cleanRequired(ctx.tenantId, entity, body?.required_stages);
    const visible = await this.cleanVisible(ctx.tenantId, body?.visible_to);
    const tooltip = body?.tooltip === undefined || body?.tooltip === null ? null : asText(body.tooltip, 'The tooltip', 250) || null;

    try {
      return await this.db.transaction(async (client) => {
        const n = (await client.query(`SELECT count(*)::int AS n, COALESCE(max(position), 0) AS pos FROM custom_fields WHERE entity = $1`, [entity])).rows[0];
        if (n.n >= MAX_FIELDS) {
          throw new HttpException({ statusCode: 402, limit: true, message: `A company can have at most ${MAX_FIELDS} custom fields on one kind of record. Remove one to add another.` }, HttpStatus.PAYMENT_REQUIRED);
        }
        const code = `cf_${randomBytes(5).toString('hex')}`;
        const r = await client.query(
          `INSERT INTO custom_fields (tenant_id, entity, code, label, type, options, config, required_stages, visible_to, tooltip, position, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
           RETURNING id, entity, code, label, type, options, config, required_stages, visible_to, tooltip, position`,
          [ctx.tenantId, entity, code, label, type, JSON.stringify(options), JSON.stringify(config), required, visible, tooltip, n.pos + 1, ctx.userId ?? null]
        );
        return r.rows[0] as FieldDef;
      }, ctx);
    } catch (err) {
      if ((err as { code?: string }).code === '23505') throw new ConflictException(`A field called “${label}” already exists on this kind of record`);
      if ((err as { code?: string }).code === '23503') throw new BadRequestException('That record type does not exist');
      throw err;
    }
  }

  private async cleanVisible(tenantId: string, raw: unknown): Promise<string[] | null> {
    if (raw === undefined || raw === null) return null;
    if (!Array.isArray(raw)) throw new BadRequestException('Choose who can see the field');
    const ids = [...new Set(raw as string[])];
    if (ids.length === 0) return null;
    if (ids.some((i) => typeof i !== 'string' || !UUID.test(i))) throw new BadRequestException('Choose who can see the field');
    await this.assertMembers(tenantId, ids);
    return ids;
  }

  async update(ctx: Who, id: string, body: Record<string, unknown>) {
    const cur = (await this.tq(ctx.tenantId).query(`SELECT * FROM custom_fields WHERE id = $1`, [id])).rows[0] as FieldDef | undefined;
    if (!cur) throw new NotFoundException('Field not found');
    if (body?.type !== undefined && body.type !== cur.type) throw new BadRequestException('A field’s type cannot change. Add a new field instead');
    if (body?.entity !== undefined && body.entity !== cur.entity) throw new BadRequestException('A field cannot move to another kind of record');
    const label = body?.label === undefined ? cur.label : asText(body.label, 'The name', 60);
    if (!label) throw new BadRequestException('The field needs a name');
    const options = cur.type === 'list' || cur.type === 'multilist' ? (body?.options === undefined ? cur.options : this.cleanOptions(body.options, cur.options)) : [];
    const required = body?.required_stages === undefined ? cur.required_stages : await this.cleanRequired(ctx.tenantId, cur.entity, body.required_stages);
    const visible = body?.visible_to === undefined ? cur.visible_to : await this.cleanVisible(ctx.tenantId, body.visible_to);
    const tooltip = body?.tooltip === undefined ? cur.tooltip : body.tooltip === null ? null : asText(body.tooltip, 'The tooltip', 250) || null;

    try {
      await this.db.transaction(async (client) => {
        await showDeleted(client);
        await companyWide(client);
        await client.query(
          `UPDATE custom_fields SET label = $2, options = $3, required_stages = $4, visible_to = $5, tooltip = $6 WHERE id = $1`,
          [id, label, JSON.stringify(options), required, visible, tooltip]
        );
        // A choice that was removed disappears from the records that held it.
        const gone = (cur.options ?? []).filter((o) => !options.some((n) => n.code === o.code)).map((o) => o.code);
        if (gone.length) {
          const table = tableOf(cur.entity);
          if (cur.type === 'list') {
            await client.query(`UPDATE ${table} SET custom = custom - $1::text WHERE custom ->> $1::text = ANY($2::text[])`, [cur.code, gone]);
          } else if (cur.type === 'multilist') {
            await client.query(
              `UPDATE ${table} SET custom = CASE
                 WHEN (SELECT count(*) FROM jsonb_array_elements_text(custom -> $1::text) e WHERE e <> ALL($2::text[])) = 0 THEN custom - $1::text
                 ELSE jsonb_set(custom, ARRAY[$1::text], (SELECT jsonb_agg(e) FROM jsonb_array_elements_text(custom -> $1::text) e WHERE e <> ALL($2::text[]))) END
               WHERE jsonb_typeof(custom -> $1::text) = 'array'`,
              [cur.code, gone]
            );
          }
        }
      }, ctx);
    } catch (err) {
      if ((err as { code?: string }).code === '23505') throw new ConflictException(`A field called “${label}” already exists on this kind of record`);
      throw err;
    }
    return (await this.tq(ctx.tenantId).query(`SELECT id, entity, code, label, type, options, config, required_stages, visible_to, tooltip, position FROM custom_fields WHERE id = $1`, [id])).rows[0] as FieldDef;
  }

  /** How many records hold a value in the field, so deleting it can say what it will lose: the whole company's, as deleting clears them all. */
  async usage(tenantId: string, id: string) {
    return this.db.transaction(async (client) => {
      await showDeleted(client);
      await companyWide(client);
      const f = (await client.query(`SELECT entity, code, label FROM custom_fields WHERE id = $1`, [id])).rows[0];
      if (!f) throw new NotFoundException('Field not found');
      const n = (await client.query(`SELECT count(*)::int AS n FROM ${tableOf(f.entity as AnyEntity)} WHERE custom ? $1::text`, [f.code])).rows[0].n as number;
      return { label: f.label as string, records: n };
    }, { tenantId });
  }

  /** Deletes the field and, with it, its value on every record: that data cannot be brought back. */
  async remove(ctx: Who, id: string) {
    return this.db.transaction(async (client) => {
      // Records in the recycle bin lose the field's value too.
      await showDeleted(client);
      await companyWide(client);
      const f = (await client.query(`SELECT entity, code, label FROM custom_fields WHERE id = $1 FOR UPDATE`, [id])).rows[0];
      if (!f) throw new NotFoundException('Field not found');
      const r = await client.query(`UPDATE ${tableOf(f.entity as AnyEntity)} SET custom = custom - $1::text WHERE custom ? $1::text`, [f.code]);
      await client.query(`DELETE FROM custom_fields WHERE id = $1`, [id]);
      return { deleted: true, label: f.label as string, records_cleared: r.rowCount ?? 0 };
    }, ctx);
  }

  async reorder(ctx: Who, entity: string, ids: unknown) {
    if (!isEntity(entity)) throw new BadRequestException('Unknown kind of record');
    if (!Array.isArray(ids) || ids.some((i) => typeof i !== 'string' || !UUID.test(i))) throw new BadRequestException('Send the fields in order');
    await this.db.transaction(async (client) => {
      const have = (await client.query(`SELECT id FROM custom_fields WHERE entity = $1`, [entity])).rows.map((r: { id: string }) => r.id);
      if (have.length !== ids.length || ids.some((i) => !have.includes(i as string))) throw new BadRequestException('The list of fields changed. Reload and try again');
      for (const [i, id] of (ids as string[]).entries()) await client.query(`UPDATE custom_fields SET position = $2 WHERE id = $1`, [id, i + 1]);
    }, ctx);
    return this.list(ctx, entity, true);
  }

  /** Up to 8 records of one kind matching some text, for choosing the target of a link-to-record field. */
  async recordSearch(tenantId: string, target: string, q: unknown) {
    if (!(target in RECORD_TARGETS)) throw new BadRequestException('Unknown kind of record');
    const text = typeof q === 'string' ? q.trim().slice(0, 100) : '';
    const like = `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const sql: Record<string, string> = {
      contact: `SELECT id, crm_person_name(first_name, last_name, salutation) AS name, COALESCE(email, phone) AS detail FROM contacts
                WHERE $1 = '' OR (first_name || ' ' || COALESCE(last_name, '')) ILIKE $2 OR email ILIKE $2 ORDER BY created_at DESC LIMIT 8`,
      company: `SELECT id, name, gstin AS detail FROM companies WHERE $1 = '' OR name ILIKE $2 OR gstin ILIKE $2 ORDER BY created_at DESC LIMIT 8`,
      deal: `SELECT id, name, status AS detail FROM deals WHERE $1 = '' OR name ILIKE $2 ORDER BY updated_at DESC LIMIT 8`,
      lead: `SELECT id, crm_lead_name(name, first_name, last_name, salutation, company_name) AS name, COALESCE(phone, email) AS detail FROM leads WHERE $1 = '' OR name ILIKE $2 OR phone ILIKE $2 ORDER BY created_at DESC LIMIT 8`,
    };
    return { results: (await this.tq(tenantId).query(sql[target], [text, like])).rows };
  }

  /** Names of linked records, for showing a link-to-record field. Only records of this company are found. */
  async recordNames(tenantId: string, target: string, ids: unknown) {
    if (!(target in RECORD_TARGETS)) throw new BadRequestException('Unknown kind of record');
    const list = (Array.isArray(ids) ? ids : String(ids ?? '').split(',')).filter((i): i is string => typeof i === 'string' && UUID.test(i)).slice(0, 50);
    if (!list.length) return {};
    const table = RECORD_TARGETS[target as keyof typeof RECORD_TARGETS];
    const label = target === 'contact' ? `crm_person_name(first_name, last_name, salutation)` : target === 'lead' ? `crm_lead_name(name, first_name, last_name, salutation, company_name)` : `name`;
    const r = await this.tq(tenantId).query(`SELECT id, ${label} AS name FROM ${table} WHERE id = ANY($1::uuid[])`, [list]);
    return Object.fromEntries(r.rows.map((x: { id: string; name: string }) => [x.id, x.name]));
  }

  /**
   * Checks what a form or the API sends for the custom fields and returns the record's whole `custom`: the old values with
   * these changes applied. An empty value removes the field. `lenient` also takes the text an Excel import has (labels for
   * choices, 12-Dec-2026 style dates, rupees for money). With `enforce`, fields required on every save (and at `stageKey`) must be filled.
   * Fields required on every save are asked of people only: an enquiry from a web form, a call or a message (no signed-in person) is never
   * lost because staff require a field its sender was not asked for. Automation that moves a record to a stage (systemStages) still needs that stage's own required fields. The next person who edits the record's custom fields is asked for it.
   */
  async clean(
    ctx: Who,
    entity: AnyEntity,
    input: unknown,
    opts: { existing?: Record<string, unknown> | null; lenient?: boolean; enforce?: boolean; stageKey?: string | null; q?: Q; defs?: FieldDef[]; systemStages?: boolean } = {}
  ): Promise<{ custom: Record<string, unknown>; changed: string[] }> {
    const existing = { ...opts.existing };
    const defs = opts.defs ?? (await this.defs(ctx.tenantId, entity, opts.q));
    const out = { ...existing };
    const changed: string[] = [];
    if (input !== undefined) {
      if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException('Custom fields must be an object of field codes and values');
      const byCode = new Map(defs.map((d) => [d.code, d]));
      const q = opts.q ?? this.tq(ctx.tenantId);
      for (const [code, raw] of Object.entries(input as Record<string, unknown>)) {
        const def = byCode.get(code);
        if (!def) throw new BadRequestException(`Unknown custom field “${code}”`);
        if (!canSee(def, ctx.userId)) throw new ForbiddenException('You cannot change a field that is kept from you');
        const value = await this.coerce(def, raw, !!opts.lenient, q);
        const before = JSON.stringify(existing[code] ?? null);
        if (value === undefined) delete out[code];
        else out[code] = value;
        if (before !== JSON.stringify(out[code] ?? null)) changed.push(def.label);
      }
    }
    if (opts.enforce && (ctx.userId || opts.systemStages)) {
      // With no person, only the stage's own required fields are checked (automation moving a record); the rest is asked of people only.
      const missing = requiredFields(defs, out, opts.stageKey, ctx.userId)
        .filter((d) => ctx.userId || (!!opts.stageKey && d.required_stages.includes(opts.stageKey)))
        .map((d) => d.label);
      if (missing.length) throw new BadRequestException(`Fill in the ${missing.join(' and ')} first.`);
    }
    return { custom: out, changed };
  }

  /**
   * The custom values a new record takes from the one it is made from: a deal from a quote, a quote or an invoice from a deal, an invoice from
   * a quote. With `create` the fields the new kind lacks are made first (the caller has checked the right).
   */
  async carry(ctx: Who, from: unknown, id: unknown, to: unknown, create = false): Promise<{ custom: Record<string, unknown>; unmatched: string[] }> {
    const paths = ['quote>deal', 'deal>quote', 'deal>invoice', 'quote>invoice'];
    if (!paths.includes(`${String(from)}>${String(to)}`)) throw new BadRequestException('Fields cannot be carried between these records');
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) throw new BadRequestException('Choose the record to carry from');
    return this.db.transaction(async (client) => {
      const sql = from === 'deal' ? 'SELECT custom FROM deals WHERE id = $1' : "SELECT custom FROM invoices WHERE id = $1 AND invoice_type = 'quote'";
      const row = (await client.query(sql, [id])).rows[0];
      if (!row) throw new NotFoundException('That record does not exist or you cannot see it');
      return this.copy(ctx, from as Entity, to as Entity, row.custom ?? {}, { create, q: client });
    }, ctx);
  }

  /**
   * Carries custom values from one kind of record to another, as when a lead converts: a value goes to the field with the
   * same name and type on the other kind. With create, a missing field is made on the other kind (copying its choices).
   * Returns the values for the new record, and the names of fields that had nowhere to go.
   */
  async copy(
    ctx: Who,
    from: Entity,
    to: Entity,
    values: Record<string, unknown>,
    opts: { create?: boolean; q: Q }
  ): Promise<{ custom: Record<string, unknown>; unmatched: string[] }> {
    const fromDefs = (await this.defs(ctx.tenantId, from, opts.q)).filter((d) => canSee(d, ctx.userId) && !isEmpty(values[d.code]));
    const toDefs = await this.defs(ctx.tenantId, to, opts.q);
    const out: Record<string, unknown> = {};
    const unmatched: string[] = [];
    for (const d of fromDefs) {
      const same = (t: FieldDef) => t.label.toLowerCase() === d.label.toLowerCase();
      let target = toDefs.find((t) => same(t) && t.type === d.type && (d.type !== 'record' || t.config.target === d.config.target) && canSee(t, ctx.userId) && !opensWiderThan(t, d));
      // A field with this name but another type, or one limited to other people, blocks making a copy.
      if (!target && opts.create && !toDefs.some(same) && toDefs.length < MAX_FIELDS) {
        const r = await opts.q.query(
          `INSERT INTO custom_fields (tenant_id, entity, code, label, type, options, config, tooltip, position, created_by, visible_to)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           RETURNING id, entity, code, label, type, options, config, required_stages, visible_to, tooltip, position`,
          [ctx.tenantId, to, `cf_${randomBytes(5).toString('hex')}`, d.label, d.type, JSON.stringify(d.options), JSON.stringify(d.config), d.tooltip, toDefs.length + 1, ctx.userId ?? null, d.visible_to]
        );
        target = r.rows[0] as FieldDef;
        toDefs.push(target);
      }
      if (!target) {
        unmatched.push(d.label);
        continue;
      }
      const v = values[d.code];
      // Choices are matched by name, since each field has its own codes.
      const byLabel = (code: unknown) => {
        const label = d.options.find((o) => o.code === code)?.label.toLowerCase();
        return target!.options.find((o) => o.label.toLowerCase() === label)?.code;
      };
      if (d.type === 'list') {
        const c = byLabel(v);
        if (c) out[target.code] = c;
      } else if (d.type === 'multilist') {
        const cs = (v as unknown[]).map(byLabel).filter((c): c is string => !!c);
        if (cs.length) out[target.code] = cs;
      } else {
        out[target.code] = v;
      }
    }
    return { custom: out, unmatched };
  }

  /** One value, checked for its field's type. `undefined` means no value (the field is cleared). */
  private async coerce(def: FieldDef, raw: unknown, lenient: boolean, q: Q): Promise<unknown> {
    if (isEmpty(raw)) return undefined;
    const bad = (why: string) => new BadRequestException(`${def.label}: ${why}`);
    switch (def.type) {
      case 'text':
        return asText(raw, def.label, 500);
      case 'address':
        return asText(raw, def.label, 1000);
      case 'url': {
        const s = asText(raw, def.label, 500);
        if (!/^(https?:\/\/)?[\w-]+(\.[\w-]+)+(:\d+)?([/?#]\S*)?$/i.test(s)) throw bad('enter a web address like example.in');
        return s;
      }
      case 'number': {
        const n = typeof raw === 'number' ? raw : lenient || typeof raw === 'string' ? Number(String(raw).replace(/[,\s]/g, '')) : NaN;
        if (!Number.isFinite(n) || Math.abs(n) >= 1e15) throw bad('enter a number');
        return n;
      }
      case 'money': {
        // Stored in paise. A form sends paise; an import sends rupees as people write them.
        const n = typeof raw === 'number' && !lenient ? raw : Math.round(Number(String(raw).replace(/[₹,\s]/g, '')) * (lenient || typeof raw === 'string' ? 100 : 1));
        if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0 || n > 1e13) throw bad('enter an amount in rupees');
        return n;
      }
      case 'date': {
        let s = asText(raw, def.label, 40);
        if (lenient) s = writtenDate(s)?.date ?? s;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s)) || new Date(s).toISOString().slice(0, 10) !== s) throw bad('enter a date like 2026-12-31');
        return s;
      }
      case 'datetime': {
        const s = asText(raw, def.label, 60);
        // A sheet's date and time is Indian time, as the export writes it.
        const w = lenient ? writtenDate(s) : null;
        const t = Date.parse(w ? `${w.date}T${w.time ?? '00:00'}:00+05:30` : s);
        if (Number.isNaN(t)) throw bad('enter a date and time');
        return new Date(t).toISOString();
      }
      case 'boolean': {
        if (typeof raw === 'boolean') return raw;
        const s = String(raw).trim().toLowerCase();
        if (lenient && ['yes', 'y', 'true', '1'].includes(s)) return true;
        if (lenient && ['no', 'n', 'false', '0'].includes(s)) return false;
        throw bad('choose yes or no');
      }
      case 'list': {
        const s = asText(raw, def.label, 100);
        const o = def.options.find((x) => x.code === s) ?? (lenient ? def.options.find((x) => x.label.toLowerCase() === s.toLowerCase()) : undefined);
        if (!o) throw bad('choose one of the listed choices');
        return o.code;
      }
      case 'multilist': {
        const items = Array.isArray(raw) ? raw : lenient ? String(raw).split(/[;,|]/) : null;
        if (!items) throw bad('choose from the listed choices');
        if (items.length > MAX_OPTIONS) throw bad('too many choices');
        const codes = items.map((x) => {
          const s = asText(x, def.label, 100);
          const o = def.options.find((z) => z.code === s) ?? (lenient ? def.options.find((z) => z.label.toLowerCase() === s.toLowerCase()) : undefined);
          if (!o) throw bad('choose from the listed choices');
          return o.code;
        });
        return [...new Set(codes)];
      }
      case 'person': {
        const s = asText(raw, def.label, 200);
        let id: string | undefined = UUID.test(s) ? s : undefined;
        if (!id && lenient) {
          id = (await q.query(`SELECT id FROM tenant_members() WHERE status = 'active' AND (lower(email) = lower($1) OR lower(full_name) = lower($1)) LIMIT 1`, [s])).rows[0]?.id;
        }
        if (!id) throw bad('choose a person from this company');
        const ok = (await q.query(`SELECT 1 FROM tenant_members() WHERE id = $1 AND status = 'active'`, [id])).rows.length;
        if (!ok) throw bad('choose an active person from this company');
        return id;
      }
      case 'record': {
        if (lenient) throw bad('links to records cannot be imported');
        const s = asText(raw, def.label, 60);
        if (!UUID.test(s)) throw bad('choose a record');
        const table = RECORD_TARGETS[def.config.target ?? 'contact'];
        // Row-level security limits the lookup to this company, so another company's record is simply not found.
        if (!(await q.query(`SELECT 1 FROM ${table} WHERE id = $1`, [s])).rows.length) throw bad(`that ${def.config.target ?? 'record'} does not exist`);
        return s;
      }
    }
  }
}
