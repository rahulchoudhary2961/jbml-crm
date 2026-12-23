import { BadRequestException, ForbiddenException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { canEditSql, lockInScope, refuseEdit, withCompanyWide } from '../common/access.js';
import { MAX_BULK } from '../common/bulk.js';
import { CF_CODE, CF_SORTABLE, DATE, UUID, customOrder, customWhere, text } from '../common/list-sql.js';
import { moveToBin } from '../common/recycle.js';
import { canSee, CustomFieldsService, type FieldDef, type ItemEntity } from '../custom-fields/custom-fields.service.js';
import { DatabaseService } from '../database/database.service.js';
import { csvText, day, rupees } from '../exports/csv.js';
import { RecordTypesService, type RecordType } from './record-types.service.js';

/** Who is asking. With no userId the work is the system's (an automation rule with nobody behind it): it reaches every item. */
export type ItemCtx = { tenantId: string; userId?: string };
type Q = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }> };
type Row = Record<string, any>;

export const LINK_KINDS = ['contact', 'company', 'deal', 'item'] as const;
export type LinkKind = (typeof LINK_KINDS)[number];
const LINK_COL: Record<LinkKind, string> = { contact: 'contact_id', company: 'company_id', deal: 'deal_id', item: 'linked_item_id' };
const LINK_TABLE: Record<LinkKind, string> = { contact: 'contacts', company: 'companies', deal: 'deals', item: 'crm_items' };
const MAX_LINKS = 100;
export const EXPORT_CAP = 20_000;
export const MAX_IMPORT = 5000;

/** The columns a list can be sorted by. */
const SORTS: Record<string, string> = {
  title: 'lower(i.title)',
  stage: 's.position',
  owner: 'lower(om.name)',
  amount: 'i.amount_in_paise',
  created: 'i.created_at',
  updated: 'i.updated_at',
};
const DESC_BY_DEFAULT = ['amount', 'created', 'updated'];

export type ItemQuery = {
  search?: string;
  stage?: string;
  semantic?: 'open' | 'won' | 'lost';
  owner?: string;
  from?: string;
  to?: string;
  sort: string;
  dir: 'asc' | 'desc';
  custom: Record<string, string>;
};

/** Checks a list's filters: an unknown sort, stage or column is refused, not ignored. */
export function cleanItemQuery(raw: Record<string, unknown> | undefined, type: RecordType, defs: FieldDef[]): ItemQuery {
  const search = text(raw?.search, 'search', 100);
  const stage = text(raw?.stage, 'stage');
  if (stage && stage !== 'any' && !type.stages.some((s) => s.id === stage)) throw new BadRequestException('stage must be one of this record type’s stages');
  const semantic = text(raw?.semantic, 'semantic');
  if (semantic && semantic !== 'any' && !['open', 'won', 'lost'].includes(semantic)) throw new BadRequestException('semantic must be open, won, lost or any');
  const owner = text(raw?.owner, 'owner');
  if (owner && owner !== 'any' && owner !== 'none' && !UUID.test(owner)) throw new BadRequestException('owner must be a person, none or any');
  const from = text(raw?.from, 'from');
  const to = text(raw?.to, 'to');
  if ((from && !DATE.test(from)) || (to && !DATE.test(to))) throw new BadRequestException('Dates must look like 2026-12-31');
  const sort = text(raw?.sort, 'sort') ?? 'updated';
  const def = CF_CODE.test(sort) ? defs.find((d) => d.code === sort) : undefined;
  if (!SORTS[sort] && !(def && CF_SORTABLE.includes(def.type))) throw new BadRequestException(`Cannot sort by ${sort}`);
  const dirRaw = text(raw?.dir, 'dir');
  if (dirRaw && dirRaw !== 'asc' && dirRaw !== 'desc') throw new BadRequestException('dir must be asc or desc');
  const custom: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw ?? {})) {
    if (!CF_CODE.test(k) || v === undefined || v === null || v === '') continue;
    if (!defs.some((d) => d.code === k)) throw new BadRequestException('One of the filters is a field that no longer exists');
    custom[k] = String(v).slice(0, 200);
  }
  return {
    search,
    stage: stage === 'any' ? undefined : stage,
    semantic: semantic === 'any' ? undefined : (semantic as ItemQuery['semantic']),
    owner: owner === 'any' ? undefined : owner,
    from,
    to,
    sort,
    dir: (dirRaw as 'asc' | 'desc' | undefined) ?? (DESC_BY_DEFAULT.includes(sort) ? 'desc' : 'asc'),
    custom,
  };
}

const scopeSql = (action: 'delete', alias: string) => {
  const at = (level: string) => `${alias}.record_type_id IN (SELECT l.record_type_id FROM crm_item_levels('${action}') l WHERE l.level = '${level}')`;
  return `(CASE WHEN ${at('all')} THEN true WHEN ${at('shared')} THEN (${alias}.owner_id = crm_uid() OR ${alias}.visible_to_all) WHEN ${at('own')} THEN COALESCE(${alias}.owner_id = crm_uid(), false) ELSE false END)`;
};

const SELECT = `SELECT i.id, i.record_type_id, i.title, i.stage_id, s.name AS stage_name, s.color AS stage_color, s.semantic AS stage_semantic,
       i.owner_id, om.name AS owner_name, i.visible_to_all, i.custom, i.amount_in_paise, i.amount_manual, i.products_total_in_paise, i.products_count,
       i.created_by, i.updated_by, i.created_at, i.updated_at, i.stage_changed_at, ${canEditSql('crm_items', 'i')} AS can_edit
  FROM crm_items i
  JOIN crm_record_type_stages s ON s.id = i.stage_id
  LEFT JOIN (SELECT id, COALESCE(full_name, email) AS name FROM tenant_members()) om ON om.id = i.owner_id`;

/**
 * Items of a company's own record types (CRM-47): one generic service for every type, so a new type has a list, a board, a form and a
 * timeline with no code change. Row-level security decides who sees and changes which items (the type's level on the person's roles);
 * the checks here only give clear answers.
 *
 * This is also the surface the automation engine calls: get, create, updateFields, changeStage, changeOwner and remove all take
 * { tenantId, userId? }. With a person, their role applies; with none, the work is the system's and the timeline shows no actor.
 */
@Injectable()
export class ItemsService {
  constructor(
    private db: DatabaseService,
    private cf: CustomFieldsService,
    private types: RecordTypesService
  ) {}

  private entity = (typeId: string): ItemEntity => `type:${typeId}`;

  private where(q: ItemQuery, defs: FieldDef[], params: unknown[]): string {
    const p = (v: unknown) => `$${params.push(v)}`;
    const parts: string[] = [];
    if (q.search) parts.push(`i.title ILIKE ${p(`%${q.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`)}`);
    if (q.stage) parts.push(`i.stage_id = ${p(q.stage)}`);
    if (q.semantic) parts.push(`s.semantic = ${p(q.semantic)}`);
    if (q.owner === 'none') parts.push('i.owner_id IS NULL');
    else if (q.owner) parts.push(`i.owner_id = ${p(q.owner)}`);
    if (q.from) parts.push(`i.created_at >= (${p(q.from)}::date)::timestamp AT TIME ZONE 'Asia/Kolkata'`);
    if (q.to) parts.push(`i.created_at < ((${p(q.to)}::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')`);
    for (const [code, raw] of Object.entries(q.custom)) {
      const def = defs.find((d) => d.code === code)!;
      parts.push(customWhere('i', def, raw, p));
    }
    return parts.length ? parts.join(' AND ') : 'true';
  }

  private order(q: ItemQuery, defs: FieldDef[]): string {
    const def = CF_CODE.test(q.sort) ? defs.find((d) => d.code === q.sort) : undefined;
    const col = def ? customOrder('i', def) : SORTS[q.sort];
    return `${col} ${q.dir.toUpperCase()} NULLS LAST, i.id`;
  }

  private async setup(ctx: ItemCtx, typeId: string, raw: Record<string, unknown> | undefined, client: Q) {
    const type = await this.types.get(ctx, typeId, false, client);
    const defs = (await this.cf.defs(ctx.tenantId, this.entity(typeId), client)).filter((d) => canSee(d, ctx.userId));
    return { type, defs, q: cleanItemQuery(raw, type, defs) };
  }

  /** One page of a type's items with the true total; filters, search and sort are worked out in the database. */
  async list(ctx: ItemCtx, typeId: string, raw: Record<string, unknown> = {}, paging: { skip?: number; take?: number; max?: number } = {}) {
    const take = Math.min(Math.max(Math.floor(Number(paging.take ?? raw.take ?? 50)) || 50, 1), paging.max ?? 200);
    const skip = Math.max(Math.floor(Number(paging.skip ?? raw.skip ?? 0)) || 0, 0);
    return this.db.transaction(async (client) => {
      const { q, defs } = await this.setup(ctx, typeId, raw, client);
      const params: unknown[] = [typeId];
      const where = this.where(q, defs, params);
      const rows = (await client.query(`${SELECT} WHERE i.record_type_id = $1 AND ${where} ORDER BY ${this.order(q, defs)} LIMIT ${take} OFFSET ${skip}`, params)).rows;
      const total = (await client.query(`SELECT count(*)::int AS n, COALESCE(sum(i.amount_in_paise), 0)::bigint AS amount FROM crm_items i JOIN crm_record_type_stages s ON s.id = i.stage_id LEFT JOIN (SELECT id, COALESCE(full_name, email) AS name FROM tenant_members()) om ON om.id = i.owner_id WHERE i.record_type_id = $1 AND ${where}`, params)).rows[0];
      return { items: rows, total: total.n as number, amount: Number(total.amount), skip, take };
    }, ctx);
  }

  /** The board: each stage's first `take` items (most recently changed first), its true count and the sum of its amounts, in one query. */
  async board(ctx: ItemCtx, typeId: string, raw: Record<string, unknown> = {}, take = 25) {
    const n = Math.min(Math.max(Math.floor(take) || 25, 1), 100);
    return this.db.transaction(async (client) => {
      const { type, q, defs } = await this.setup(ctx, typeId, { ...raw, stage: undefined, sort: raw.sort ?? 'updated' }, client);
      const params: unknown[] = [typeId];
      const where = this.where(q, defs, params);
      const rows = (
        await client.query(
          `SELECT * FROM (
             SELECT x.*, row_number() OVER (PARTITION BY x.stage_id ORDER BY ${this.order(q, defs).replace(/\bi\./g, 'x.').replace(/\bs\.position\b/g, 'x.stage_position').replace(/\blower\(om\.name\)/g, 'lower(x.owner_name)')}) AS rn,
                    count(*) OVER (PARTITION BY x.stage_id)::int AS stage_total, COALESCE(sum(x.amount_in_paise) OVER (PARTITION BY x.stage_id), 0)::bigint AS stage_amount
               FROM (${SELECT.replace('SELECT i.id,', 'SELECT s.position AS stage_position, i.id,')} WHERE i.record_type_id = $1 AND ${where}) x
           ) y WHERE y.rn <= ${n}`,
          params
        )
      ).rows;
      return {
        columns: type.stages.map((s) => {
          const here = rows.filter((r) => r.stage_id === s.id);
          return {
            stage: s,
            total: here[0]?.stage_total ?? 0,
            amount: Number(here[0]?.stage_amount ?? 0),
            items: here.map(({ rn: _rn, stage_total: _t, stage_amount: _a, stage_position: _p, ...r }) => r),
          };
        }),
      };
    }, ctx);
  }

  private async links(client: Q, itemId: string) {
    const r = await client.query(
      `SELECT l.id, l.created_at,
              CASE WHEN l.contact_id IS NOT NULL THEN 'contact' WHEN l.company_id IS NOT NULL THEN 'company' WHEN l.deal_id IS NOT NULL THEN 'deal' ELSE 'item' END AS kind,
              COALESCE(l.contact_id, l.company_id, l.deal_id, CASE WHEN l.item_id = $1 THEN l.linked_item_id ELSE l.item_id END) AS target_id,
              COALESCE(c.first_name || COALESCE(' ' || c.last_name, ''), co.name, d.name, oi.title) AS name,
              COALESCE(c.email, co.gstin, d.status, ot.name) AS detail,
              oi.record_type_id AS type_id
         FROM crm_item_links l
         LEFT JOIN contacts c ON c.id = l.contact_id
         LEFT JOIN companies co ON co.id = l.company_id
         LEFT JOIN deals d ON d.id = l.deal_id
         LEFT JOIN crm_items oi ON oi.id = CASE WHEN l.item_id = $1 THEN l.linked_item_id ELSE l.item_id END AND oi.id <> $1
         LEFT JOIN crm_record_types ot ON ot.id = oi.record_type_id
        WHERE l.item_id = $1 OR l.linked_item_id = $1
        ORDER BY l.created_at, l.id`,
      [itemId]
    );
    // A linked record the person cannot see is shown as there, without its name.
    return r.rows.map((x) => ({ ...x, visible: x.name !== null, name: x.name ?? 'A record you cannot see' }));
  }

  /** One item with its type, stages, links and what the person may do with it. Out of reach: "not found". */
  async get(ctx: ItemCtx, itemId: string) {
    if (!UUID.test(String(itemId))) throw new NotFoundException('Item not found');
    return this.db.transaction(async (client) => {
      const item = (await client.query(`${SELECT.replace('AS can_edit', `AS can_edit, ${scopeSql('delete', 'i')} AS can_delete`)} WHERE i.id = $1`, [itemId])).rows[0];
      if (!item) throw new NotFoundException('Item not found');
      const type = await this.types.get(ctx, item.record_type_id, true, client);
      return { ...item, type, links: await this.links(client, itemId) };
    }, ctx);
  }

  private async activeMember(client: Q, userId: string) {
    if (!UUID.test(userId) || !(await client.query(`SELECT 1 FROM tenant_members() WHERE id = $1 AND status = 'active'`, [userId])).rows.length) {
      throw new BadRequestException('Choose someone active in your company as the owner');
    }
  }

  private cleanTitle(v: unknown): string {
    const s = typeof v === 'string' ? v.trim() : '';
    if (!s) throw new BadRequestException('The item needs a title');
    if (s.length > 255) throw new BadRequestException('Keep the title under 255 characters');
    return s;
  }

  private cleanAmount(v: unknown): number | null {
    if (v === null || v === '') return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0 || n > 1e13) throw new BadRequestException('The amount must be a whole number of paise, 0 or more');
    return n;
  }

  /** Checks one link: the type allows it and the person can see what it points at. */
  private async checkLink(client: Q, type: RecordType, kind: unknown, targetId: unknown, selfId?: string): Promise<{ kind: LinkKind; id: string }> {
    if (typeof kind !== 'string' || !(LINK_KINDS as readonly string[]).includes(kind)) throw new BadRequestException(`A link is to one of: ${LINK_KINDS.join(', ')}`);
    const k = kind as LinkKind;
    if (typeof targetId !== 'string' || !UUID.test(targetId)) throw new BadRequestException('Choose the record to link');
    if (k === 'contact' && !type.link_contacts) throw new BadRequestException(`${type.name} cannot be linked to contacts`);
    if (k === 'company' && !type.link_companies) throw new BadRequestException(`${type.name} cannot be linked to companies`);
    if (k === 'deal' && !type.link_deals) throw new BadRequestException(`${type.name} cannot be linked to deals`);
    if (k === 'item' && targetId === selfId) throw new BadRequestException('An item cannot be linked to itself');
    const found = (await client.query(`SELECT ${k === 'item' ? 'record_type_id' : 'id'} AS x FROM ${LINK_TABLE[k]} WHERE id = $1`, [targetId])).rows[0];
    if (!found) throw new BadRequestException(`That ${k === 'item' ? 'item' : k} does not exist`);
    if (k === 'item') {
      // Either type may name the other as one it links to.
      const other = (await client.query(`SELECT linked_type_ids FROM crm_record_types WHERE id = $1`, [found.x])).rows[0];
      if (!type.linked_type_ids.includes(found.x) && !(other?.linked_type_ids ?? []).includes(type.id)) throw new BadRequestException(`${type.name} cannot be linked to that kind of item`);
    }
    return { kind: k, id: targetId };
  }

  private async insertLink(client: Q, ctx: ItemCtx, itemId: string, link: { kind: LinkKind; id: string }) {
    const n = (await client.query(`SELECT count(*)::int AS n FROM crm_item_links WHERE item_id = $1`, [itemId])).rows[0].n as number;
    if (n >= MAX_LINKS) throw new BadRequestException(`An item can have at most ${MAX_LINKS} links`);
    if (link.kind === 'item') {
      // One link between two items, whichever side made it.
      const dup = await client.query(`SELECT 1 FROM crm_item_links WHERE (item_id = $1 AND linked_item_id = $2) OR (item_id = $2 AND linked_item_id = $1)`, [itemId, link.id]);
      if (dup.rows.length) return false;
    }
    const r = await client.query(
      `INSERT INTO crm_item_links (tenant_id, item_id, ${LINK_COL[link.kind]}, created_by) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING id`,
      [ctx.tenantId, itemId, link.id, ctx.userId ?? null]
    );
    if (r.rows.length) {
      await client.query(`INSERT INTO crm_history (tenant_id, item_id, kind, field, new_value, user_id) VALUES ($1, $2, 'field', 'Link added', $3, $4)`, [ctx.tenantId, itemId, `${link.kind}:${link.id}`, ctx.userId ?? null]);
    }
    return r.rows.length > 0;
  }

  /** A new item. Needs the type's "add" level; the person may give it to a colleague. Links can be made in the same step. */
  async create(ctx: ItemCtx, typeId: string, body: Record<string, any>) {
    const id = await this.db.transaction(async (client) => {
      const type = await this.types.get(ctx, typeId, true, client);
      if (type.levels.add === 'none') throw new ForbiddenException(`Your role does not let you add ${type.name.toLowerCase()}`);
      const title = this.cleanTitle(body?.title);
      const stageId = body?.stage_id ?? type.stages[0]?.id;
      if (!type.stages.some((s) => s.id === stageId)) throw new BadRequestException('Choose one of this record type’s stages');
      const owner = body?.owner_id === undefined ? (ctx.userId ?? null) : body.owner_id;
      if (owner !== null) await this.activeMember(client, String(owner));
      const amount = body?.amount_in_paise === undefined ? null : this.cleanAmount(body.amount_in_paise);
      const { custom } = await this.cf.clean(ctx, this.entity(typeId), body?.custom, { enforce: true, stageKey: stageId, q: client });
      const links = Array.isArray(body?.links) ? body.links : [];
      if (links.length > 20) throw new BadRequestException('Link at most 20 records at once');
      const checked: { kind: LinkKind; id: string }[] = [];
      for (const l of links) checked.push(await this.checkLink(client, type, l?.kind, l?.id));
      // Written company-wide: the person checked above may hand the new item to someone whose items they cannot see.
      return withCompanyWide(client, async () => {
        const row = (
          await client.query(
            `INSERT INTO crm_items (tenant_id, record_type_id, title, stage_id, owner_id, visible_to_all, custom, amount_in_paise)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
            [ctx.tenantId, typeId, title, stageId, owner, body?.visible_to_all === undefined ? true : body.visible_to_all === true, JSON.stringify(custom), amount]
          )
        ).rows[0];
        for (const l of checked) await this.insertLink(client, ctx, row.id, l);
        return row.id as string;
      });
    }, ctx);
    return this.getOrGone(ctx, id);
  }

  /** The item if the person can still see it, else just its id (they gave it to someone outside their reach). */
  private async getOrGone(ctx: ItemCtx, id: string) {
    try {
      return await this.get(ctx, id);
    } catch (err) {
      if (err instanceof NotFoundException) return { id, gone: true };
      throw err;
    }
  }

  /** Locks an item the person may change, or explains why not (out of reach: not found; can see, cannot change: 403). */
  private async lock(client: Q, itemId: string): Promise<Row> {
    if (!UUID.test(String(itemId))) throw new NotFoundException('Item not found');
    const cur = (await client.query(`SELECT i.* FROM crm_items i WHERE i.id = $1 AND ${canEditSql('crm_items', 'i')} FOR UPDATE`, [itemId])).rows[0];
    if (!cur) await refuseEdit(client, 'crm_items', itemId, 'item');
    return cur;
  }

  /**
   * Changes an item: any of title, stage_id, owner_id, visible_to_all, amount_in_paise (null goes back to the products' total) and
   * custom. Custom fields required on every save, and those required at the (new) stage, must be filled.
   */
  async update(ctx: ItemCtx, itemId: string, body: Record<string, any>) {
    const allowed = ['title', 'stage_id', 'owner_id', 'visible_to_all', 'amount_in_paise', 'custom'];
    const unknown = Object.keys(body ?? {}).filter((k) => !allowed.includes(k));
    if (unknown.length) throw new BadRequestException(`Unknown field(s): ${unknown.join(', ')}`);
    await this.db.transaction(async (client) => {
      const cur = await this.lock(client, itemId);
      const type = await this.types.get(ctx, cur.record_type_id, true, client);
      const sets: string[] = [];
      const vals: unknown[] = [itemId];
      const set = (col: string, v: unknown) => sets.push(`${col} = $${vals.push(v)}`);
      if (body.title !== undefined) set('title', this.cleanTitle(body.title));
      const stageId = body.stage_id ?? cur.stage_id;
      if (body.stage_id !== undefined) {
        if (!type.stages.some((s) => s.id === body.stage_id)) throw new BadRequestException('Choose one of this record type’s stages');
        set('stage_id', body.stage_id);
      }
      if (body.owner_id !== undefined) {
        if (body.owner_id !== null) await this.activeMember(client, String(body.owner_id));
        set('owner_id', body.owner_id);
      }
      if (body.visible_to_all !== undefined) set('visible_to_all', body.visible_to_all === true);
      if (body.amount_in_paise !== undefined) {
        const a = this.cleanAmount(body.amount_in_paise);
        if (a === null) {
          // Back to the products' total.
          await client.query(`SELECT set_config('app.products_sync', 'on', true)`);
          set('amount_manual', false);
          set('amount_in_paise', type.has_products ? cur.products_total_in_paise : null);
        } else set('amount_in_paise', a);
      }
      const { custom, changed } = await this.cf.clean(ctx, this.entity(cur.record_type_id), body.custom, { existing: cur.custom, enforce: true, stageKey: stageId, q: client });
      if (body.custom !== undefined && changed.length) set('custom', JSON.stringify(custom));
      if (!sets.length) return;
      sets.push('updated_at = now()');
      // Company-wide on exactly the locked row: a new owner can take the item out of the person's reach.
      await withCompanyWide(client, () => client.query(`UPDATE crm_items SET ${sets.join(', ')} WHERE id = $1`, vals));
      await client.query(`SELECT set_config('app.products_sync', '', true)`);
    }, ctx);
    return this.getOrGone(ctx, itemId);
  }

  /** For automation and the screens: the same checks as update. */
  updateFields(ctx: ItemCtx, itemId: string, fields: { title?: string; visible_to_all?: boolean; amount_in_paise?: number | null; custom?: Record<string, unknown> }) {
    return this.update(ctx, itemId, fields);
  }

  /** Moving to another stage (board drag, the stage bar, automation). Fields required at that stage must be filled. */
  changeStage(ctx: ItemCtx, itemId: string, stageId: string) {
    return this.update(ctx, itemId, { stage_id: stageId });
  }

  changeOwner(ctx: ItemCtx, itemId: string, ownerId: string | null) {
    return this.update(ctx, itemId, { owner_id: ownerId });
  }

  /** Moves the item to the recycle bin; it comes back from there with its links, lines, activities and timeline. */
  async remove(ctx: ItemCtx, itemId: string) {
    if (!UUID.test(String(itemId))) throw new NotFoundException('Item not found');
    return this.db.transaction(async (client) => {
      let moved: string[];
      try {
        moved = await moveToBin(client, 'crm_items', [itemId], ctx.userId);
      } catch (err) {
        if (err instanceof Error && /permission to delete/i.test(err.message)) throw new ForbiddenException('Your role does not let you delete this item');
        throw err;
      }
      if (!moved.length) {
        if ((await client.query(`SELECT 1 FROM crm_items WHERE id = $1 AND deleted_at IS NULL`, [itemId])).rows.length) throw new ForbiddenException('Your role does not let you delete this item');
        throw new NotFoundException('Item not found');
      }
      return { deleted: true, id: itemId };
    }, ctx);
  }

  /** Ids of everything a list's filter matches, for bulk actions on "all N matching". */
  private async idsMatching(ctx: ItemCtx, typeId: string, filter: Record<string, unknown>): Promise<string[]> {
    return this.db.transaction(async (client) => {
      const { q, defs } = await this.setup(ctx, typeId, filter, client);
      const params: unknown[] = [typeId];
      const where = this.where(q, defs, params);
      const r = await client.query(
        `SELECT i.id FROM crm_items i JOIN crm_record_type_stages s ON s.id = i.stage_id LEFT JOIN (SELECT id, COALESCE(full_name, email) AS name FROM tenant_members()) om ON om.id = i.owner_id
          WHERE i.record_type_id = $1 AND ${where} LIMIT ${MAX_BULK + 1}`,
        params
      );
      return r.rows.map((x) => x.id as string);
    }, ctx);
  }

  /**
   * Hand over, move to a stage, or delete many items: the ticked ids or everything a filter matches (up to 5,000). Only items the person
   * may change are touched; the rest are named and left. A move checks each item's required fields and skips those missing one.
   */
  async bulk(ctx: ItemCtx & { userId: string }, typeId: string, body: { ids?: unknown; filter?: Record<string, unknown>; action?: string; owner_id?: string | null; stage_id?: string }) {
    if (!['assign', 'delete', 'stage'].includes(body?.action ?? '')) throw new BadRequestException('action must be assign, stage or delete');
    const type = await this.types.get(ctx, typeId);
    const ids =
      body?.filter && typeof body.filter === 'object'
        ? await this.idsMatching(ctx, typeId, body.filter)
        : Array.isArray(body?.ids)
          ? [...new Set(body.ids.filter((x): x is string => typeof x === 'string' && UUID.test(x)))]
          : [];
    if (ids.length === 0) throw new BadRequestException('Choose at least one item');
    if (ids.length > MAX_BULK) throw new BadRequestException(`Choose at most ${MAX_BULK.toLocaleString('en-IN')} items at a time`);
    if (body.action === 'stage') {
      if (!type.stages.some((s) => s.id === body.stage_id)) throw new BadRequestException('Choose one of this record type’s stages');
      const skipped: { id: string; reason: string }[] = [];
      let updated = 0;
      for (const id of ids) {
        try {
          await this.update(ctx, id, { stage_id: body.stage_id });
          updated++;
        } catch (err) {
          skipped.push({ id, reason: err instanceof Error ? err.message : 'Could not move it' });
        }
      }
      return { updated, skipped };
    }
    const owner = body.owner_id ?? null;
    if (body.action === 'assign' && owner !== null && !UUID.test(owner)) throw new BadRequestException('owner_id must be a person');
    return this.db.transaction(async (client: PoolClient) => {
      if (body.action === 'assign' && owner !== null) await this.activeMember(client, owner);
      const mine = (await client.query(`SELECT id FROM crm_items WHERE id = ANY($1::uuid[]) AND record_type_id = $2`, [ids, typeId])).rows.map((r) => r.id as string);
      const locked = await lockInScope(client, 'crm_items', mine);
      let done: string[];
      if (body.action === 'assign') {
        await withCompanyWide(client, () => client.query(`UPDATE crm_items SET owner_id = $2, updated_at = now() WHERE id = ANY($1::uuid[])`, [locked, owner]));
        done = locked;
      } else {
        try {
          done = await moveToBin(client, 'crm_items', locked, ctx.userId);
        } catch (err) {
          if (err instanceof Error && /permission to delete/i.test(err.message)) throw new ForbiddenException('You do not have permission to delete one of these items, so none were deleted');
          throw err;
        }
      }
      const left = ids.filter((id) => !done.includes(id));
      return { updated: done.length, skipped: left.map((id) => ({ id, reason: 'You cannot change this one, or it is already gone' })) };
    }, ctx);
  }

  // ---------------------------------------------------------------- links

  async listLinks(ctx: ItemCtx, itemId: string) {
    return (await this.get(ctx, itemId)).links;
  }

  /** Links an item to a contact, company, deal or another item. Needs the right to change the item. */
  async addLink(ctx: ItemCtx, itemId: string, body: { kind?: unknown; id?: unknown }) {
    await this.db.transaction(async (client) => {
      const cur = await this.lock(client, itemId);
      const type = await this.types.get(ctx, cur.record_type_id, true, client);
      const link = await this.checkLink(client, type, body?.kind, body?.id, itemId);
      await this.insertLink(client, ctx, itemId, link);
    }, ctx);
    return this.listLinks(ctx, itemId);
  }

  async removeLink(ctx: ItemCtx, itemId: string, linkId: string) {
    if (!UUID.test(String(linkId))) throw new NotFoundException('Link not found');
    await this.db.transaction(async (client) => {
      await this.lock(client, itemId);
      const r = await client.query(
        `DELETE FROM crm_item_links WHERE id = $1 AND (item_id = $2 OR linked_item_id = $2)
         RETURNING CASE WHEN contact_id IS NOT NULL THEN 'contact:' || contact_id WHEN company_id IS NOT NULL THEN 'company:' || company_id
                        WHEN deal_id IS NOT NULL THEN 'deal:' || deal_id WHEN item_id = $2 THEN 'item:' || linked_item_id ELSE 'item:' || item_id END AS target`,
        [linkId, itemId]
      );
      if (!r.rows.length) throw new NotFoundException('Link not found');
      await client.query(`INSERT INTO crm_history (tenant_id, item_id, kind, field, old_value, user_id) VALUES ($1, $2, 'field', 'Link removed', $3, $4)`, [ctx.tenantId, itemId, r.rows[0].target, ctx.userId ?? null]);
    }, ctx);
    return this.listLinks(ctx, itemId);
  }

  /**
   * The items linked to a deal, contact, company or item, by type: the deal page's tab. Only types the person may read, and only items
   * they may see. A type that can link to this kind of record is listed even with no items yet, so the tab can offer "New".
   */
  async linkedTo(ctx: ItemCtx, kind: string, targetId: string) {
    if (!(LINK_KINDS as readonly string[]).includes(kind)) throw new BadRequestException(`kind must be one of: ${LINK_KINDS.join(', ')}`);
    if (!UUID.test(String(targetId))) throw new NotFoundException('Record not found');
    const k = kind as LinkKind;
    return this.db.transaction(async (client) => {
      const target = (await client.query(`SELECT ${k === 'item' ? 'record_type_id' : 'id'} AS x FROM ${LINK_TABLE[k]} WHERE id = $1`, [targetId])).rows[0];
      if (!target) throw new NotFoundException('Record not found');
      const types = await this.types.list(ctx, false, client);
      const rows = (
        await client.query(
          k === 'item'
            ? `SELECT l.id AS link_id, i.id, i.record_type_id, i.title, i.stage_id, s.name AS stage_name, s.color AS stage_color, s.semantic AS stage_semantic, i.owner_id, om.name AS owner_name, i.amount_in_paise, i.updated_at
                 FROM crm_item_links l JOIN crm_items i ON i.id = CASE WHEN l.linked_item_id = $1 THEN l.item_id ELSE l.linked_item_id END
                 JOIN crm_record_type_stages s ON s.id = i.stage_id LEFT JOIN (SELECT id, COALESCE(full_name, email) AS name FROM tenant_members()) om ON om.id = i.owner_id
                WHERE l.linked_item_id = $1 OR l.item_id = $1 ORDER BY i.updated_at DESC LIMIT 500`
            : `SELECT l.id AS link_id, i.id, i.record_type_id, i.title, i.stage_id, s.name AS stage_name, s.color AS stage_color, s.semantic AS stage_semantic, i.owner_id, om.name AS owner_name, i.amount_in_paise, i.updated_at
                 FROM crm_item_links l JOIN crm_items i ON i.id = l.item_id
                 JOIN crm_record_type_stages s ON s.id = i.stage_id LEFT JOIN (SELECT id, COALESCE(full_name, email) AS name FROM tenant_members()) om ON om.id = i.owner_id
                WHERE l.${LINK_COL[k]} = $1 ORDER BY i.updated_at DESC LIMIT 500`,
          [targetId]
        )
      ).rows.filter((r) => r.id !== targetId);
      const allows = (t: RecordType) =>
        k === 'contact' ? t.link_contacts : k === 'company' ? t.link_companies : k === 'deal' ? t.link_deals : t.id !== target.x && (t.linked_type_ids.includes(target.x) || types.find((o) => o.id === target.x)?.linked_type_ids.includes(t.id) === true);
      return {
        types: types
          .filter((t) => allows(t) || rows.some((r) => r.record_type_id === t.id))
          .map((t) => {
            const items = rows.filter((r) => r.record_type_id === t.id);
            return { type: t, items, total: items.length, can_link: allows(t) };
          }),
      };
    }, ctx);
  }

  // ---------------------------------------------------------------- import

  /**
   * Adds items from a sheet (CRM-47): title, stage by name, owner by name or email, amount in rupees, and the type's custom fields as
   * people write them. Each row is checked like an item typed on the form, fields required at its stage too; one that cannot go in is
   * named with the reason and the rest go in. Needs the type's own "import" right.
   */
  async importRows(ctx: ItemCtx & { userId: string }, typeId: string, body: { rows?: unknown; skip_existing?: unknown }) {
    const type = await this.types.get(ctx, typeId);
    if (type.levels.import === 'none') throw new ForbiddenException(`You do not have permission to import ${type.name.toLowerCase()}`);
    const rows = Array.isArray(body?.rows) ? (body.rows as Record<string, unknown>[]) : [];
    if (!rows.length) throw new BadRequestException('The file has no rows');
    if (rows.length > MAX_IMPORT) throw new BadRequestException(`Import at most ${MAX_IMPORT.toLocaleString('en-IN')} rows at a time`);
    const cell = (v: unknown) => (v === null || v === undefined ? '' : String(v as string).trim());

    return this.db.transaction(async (client) => {
      const defs = await this.cf.defs(ctx.tenantId, this.entity(typeId), client);
      const people = (await client.query(`SELECT id, COALESCE(full_name, '') AS name, email FROM tenant_members() WHERE status = 'active'`)).rows;
      const findOwner = (text: string): string => {
        const t = text.toLowerCase();
        const by = people.filter((p) => p.email.toLowerCase() === t);
        const found = by.length ? by : people.filter((p) => p.name.trim().toLowerCase() === t);
        if (!found.length) throw new BadRequestException(`Owner: nobody active in your company is called “${text}”`);
        if (found.length > 1) throw new BadRequestException(`Owner: ${found.length} people are called “${text}”. Use their email`);
        return found[0].id;
      };
      // The same person or choice is looked up once, not once for every row.
      const seen = new Map<string, Promise<{ rows: any[] }>>();
      const q: Q = {
        query: (sql, params) => {
          const key = JSON.stringify([sql, params]);
          if (!seen.has(key)) seen.set(key, client.query(sql, params));
          return seen.get(key)!;
        },
      };

      const errors: { row: number; message: string }[] = [];
      const good: { row: number; title: string; stage: string; owner: string | null; custom: string; amount: number | null }[] = [];
      for (const [i, r] of rows.entries()) {
        const row = i + 2;
        try {
          const title = this.cleanTitle(cell(r?.title));
          const stageText = cell(r?.stage);
          const stage = stageText ? type.stages.find((s) => s.name.toLowerCase() === stageText.toLowerCase()) : type.stages[0];
          if (!stage) throw new BadRequestException(`There is no stage called “${stageText}”`);
          const ownerText = cell(r?.owner);
          const amountText = cell(r?.amount).replace(/^(₹|rs\.?|inr)\s*/i, '').replace(/[,\s]/g, '');
          if (amountText && !/^\d+(\.\d+)?$/.test(amountText)) throw new BadRequestException('Amount: enter an amount in rupees');
          const { custom } = await this.cf.clean(ctx, this.entity(typeId), r?.custom ?? {}, { lenient: true, enforce: true, stageKey: stage.id, q, defs });
          good.push({ row, title, stage: stage.id, owner: ownerText ? findOwner(ownerText) : ctx.userId, custom: JSON.stringify(custom), amount: amountText ? this.cleanAmount(Math.round(Number(amountText) * 100)) : null });
        } catch (err) {
          if (!(err instanceof HttpException)) throw err;
          errors.push({ row, message: err.message });
        }
      }

      // The same sheet brought in twice: a row whose title the person already has here is left out, unless they say otherwise.
      const skipped: { row: number; title: string }[] = [];
      let add = good;
      if (body?.skip_existing !== false && good.length) {
        const have = new Set((await client.query(`SELECT DISTINCT lower(title) AS t FROM crm_items WHERE record_type_id = $1 AND lower(title) = ANY($2::text[])`, [typeId, good.map((g) => g.title.toLowerCase())])).rows.map((x) => x.t as string));
        add = good.filter((g) => !have.has(g.title.toLowerCase()));
        skipped.push(...good.filter((g) => have.has(g.title.toLowerCase())).map((g) => ({ row: g.row, title: g.title })));
      }
      // Written company-wide: the sheet may give items to people whose items this person cannot see.
      await withCompanyWide(client, async () => {
        for (let i = 0; i < add.length; i += 500) {
          const part = add.slice(i, i + 500);
          await client.query(
            `INSERT INTO crm_items (tenant_id, record_type_id, title, stage_id, owner_id, visible_to_all, custom, amount_in_paise)
             SELECT $1, $2, t.title, t.stage, t.owner, true, t.custom::jsonb, t.amount
               FROM unnest($3::text[], $4::uuid[], $5::uuid[], $6::text[], $7::bigint[]) WITH ORDINALITY AS t(title, stage, owner, custom, amount, n) ORDER BY t.n`,
            [ctx.tenantId, typeId, part.map((p) => p.title), part.map((p) => p.stage), part.map((p) => p.owner), part.map((p) => p.custom), part.map((p) => p.amount)]
          );
        }
      });
      return { created: add.length, skipped, errors };
    }, ctx);
  }

  // ---------------------------------------------------------------- export

  /** The type's list as a CSV file: the list's own filters, the person's reach, the type's export right, and the fields they may see. */
  async exportCsv(ctx: ItemCtx & { userId: string }, typeId: string, raw: Record<string, unknown>) {
    const type = await this.types.get(ctx, typeId);
    if (type.levels.export === 'none') throw new ForbiddenException(`You do not have permission to export ${type.name.toLowerCase()}`);
    const { skip: _s, take: _t, ...filters } = raw;
    const defs = (await this.cf.defs(ctx.tenantId, this.entity(typeId))).filter((d) => canSee(d, ctx.userId));
    const people = new Map<string, string>((await this.db.query(`SELECT id, COALESCE(full_name, email) AS name FROM tenant_members()`, [], ctx)).rows.map((r: Row) => [r.id, r.name]));
    const rows: Row[] = [];
    let total = 0;
    for (let skip = 0; skip < EXPORT_CAP; skip += 2000) {
      const r = await this.list(ctx, typeId, filters, { skip, take: 2000, max: 2000 });
      total = r.total;
      rows.push(...r.items);
      if (rows.length >= total || r.items.length === 0) break;
    }
    const kept = rows.slice(0, EXPORT_CAP);
    const who = (id: unknown) => people.get(String(id ?? '')) ?? '';
    const value = (d: FieldDef, row: Row): string => {
      const v = row.custom?.[d.code];
      if (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length)) return '';
      switch (d.type) {
        case 'money':
          return rupees(v);
        case 'date':
          return day(v);
        case 'datetime':
          return `${day(v)} ${new Date(new Date(v as string).getTime() + 5.5 * 3600_000).toISOString().slice(11, 16)}`;
        case 'boolean':
          return v ? 'Yes' : 'No';
        case 'list':
          return d.options.find((o) => o.code === v)?.label ?? '';
        case 'multilist':
          return (v as string[]).map((c) => d.options.find((o) => o.code === c)?.label).filter(Boolean).join(', ');
        case 'person':
          return who(v);
        default:
          return String(v);
      }
    };
    // An amount can be typed on an item of any type.
    const amounts = type.has_products || kept.some((r) => r.amount_in_paise !== null);
    const header = ['Title', 'Stage', 'Owner', ...(amounts ? ['Amount (₹)'] : []), 'Created', 'Changed', 'Added by', 'Changed by', ...defs.filter((d) => d.type !== 'record').map((d) => d.label)];
    const csv = csvText(
      header,
      kept.map((r) => [r.title, r.stage_name, who(r.owner_id), ...(amounts ? [rupees(r.amount_in_paise)] : []), day(r.created_at), day(r.updated_at), who(r.created_by), who(r.updated_by), ...defs.filter((d) => d.type !== 'record').map((d) => value(d, r))])
    );
    const slug = type.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'items';
    return { filename: `${slug}-${new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10)}.csv`, csv, rows: kept.length, matching: total, truncated: total > EXPORT_CAP };
  }
}
