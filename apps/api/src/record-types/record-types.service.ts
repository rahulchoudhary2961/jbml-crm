import { BadRequestException, ConflictException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { ACTIONS, LEVELS, type Action, type Level } from '../common/access.js';
import { showDeleted } from '../common/recycle.js';
import { DatabaseService } from '../database/database.service.js';

type Ctx = { tenantId: string; userId?: string };
type Q = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }> };

/** A company can define at most this many record types (CRM-47); past it the API answers 402, the "limit reached" state. */
export const MAX_TYPES = 20;
export const MAX_STAGES = 30;
export const ICONS = ['file', 'briefcase', 'wrench', 'truck', 'clipboard', 'star', 'box', 'calendar', 'shield', 'flag'] as const;
export const COLORS = ['info', 'success', 'warning', 'danger', 'ai', 'neutral', 'amber'] as const;
export const SEMANTICS = ['open', 'won', 'lost'] as const;
/** Adding, exporting and importing are yes or no; reading, editing and deleting reach none, own, shared or all items. */
const YES_NO: Action[] = ['add', 'export', 'import'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The stages a new type starts with, as Bitrix24's smart processes do: two to work in, one success and one failure. */
const DEFAULT_STAGES = [
  { name: 'New', color: 'info', semantic: 'open' },
  { name: 'In progress', color: 'warning', semantic: 'open' },
  { name: 'Done', color: 'success', semantic: 'won' },
  { name: 'Cancelled', color: 'danger', semantic: 'lost' },
] as const;

export type Stage = { id: string; name: string; position: number; color: string | null; semantic: (typeof SEMANTICS)[number] };
export type RecordType = {
  id: string;
  name: string;
  icon: (typeof ICONS)[number];
  color: (typeof COLORS)[number];
  has_products: boolean;
  link_contacts: boolean;
  link_companies: boolean;
  link_deals: boolean;
  linked_type_ids: string[];
  position: number;
  stages: Stage[];
  /** What the asking person may do with this type's items. */
  levels: Record<Action, Level>;
};

const name60 = (v: unknown, what: string) => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) throw new BadRequestException(`${what} needs a name`);
  if (s.length > 60) throw new BadRequestException(`${what} names are at most 60 characters`);
  return s;
};
const oneOf = <T extends string>(v: unknown, list: readonly T[], what: string, fallback?: T): T => {
  if ((v === undefined || v === null) && fallback !== undefined) return fallback;
  if (typeof v !== 'string' || !(list as readonly string[]).includes(v)) throw new BadRequestException(`${what} must be one of: ${list.join(', ')}`);
  return v as T;
};
const bool = (v: unknown, fallback: boolean) => (v === undefined || v === null ? fallback : v === true);

/**
 * Custom record types (CRM-47), Bitrix24's "smart processes": a company's own kind of record with its stages, which links it allows,
 * whether it has products, and the levels each role has on its items. The items themselves are in ItemsService. Changing a type needs
 * the CRM settings right (the controller checks); changing its permissions is for the owner and admins, like the Roles page.
 */
@Injectable()
export class RecordTypesService {
  constructor(private db: DatabaseService) {}

  private async levelsOf(q: Q): Promise<Map<string, Record<Action, Level>>> {
    const r = await q.query(`SELECT a AS action, l.record_type_id, l.level FROM unnest($1::text[]) a CROSS JOIN LATERAL crm_item_levels(a) l`, [[...ACTIONS]]);
    const out = new Map<string, Record<Action, Level>>();
    for (const x of r.rows) {
      const m = out.get(x.record_type_id) ?? (Object.fromEntries(ACTIONS.map((a) => [a, 'none'])) as Record<Action, Level>);
      m[x.action as Action] = x.level as Level;
      out.set(x.record_type_id, m);
    }
    return out;
  }

  /** Every type with its stages and the person's levels. Without `all`, only the types the person may read (the sidebar, the deal tab). */
  async list(ctx: Ctx, all = false, q?: Q): Promise<RecordType[]> {
    const run = async (c: Q) => {
      const types = (await c.query(`SELECT id, name, icon, color, has_products, link_contacts, link_companies, link_deals, linked_type_ids, position FROM crm_record_types ORDER BY position, lower(name)`)).rows;
      const stages = (await c.query(`SELECT id, record_type_id, name, position, color, semantic FROM crm_record_type_stages ORDER BY position, created_at`)).rows;
      const levels = await this.levelsOf(c);
      const none = Object.fromEntries(ACTIONS.map((a) => [a, 'none'])) as Record<Action, Level>;
      return types
        .map((t) => ({
          ...t,
          stages: stages.filter((s) => s.record_type_id === t.id).map(({ record_type_id: _r, ...s }) => s as Stage),
          levels: levels.get(t.id) ?? none,
        }))
        .filter((t) => all || t.levels.read !== 'none') as RecordType[];
    };
    return q ? run(q) : this.db.transaction((c) => run(c), ctx);
  }

  /** One type. A person who may not read its items and does not manage types gets "not found". */
  async get(ctx: Ctx, id: string, all = false, q?: Q): Promise<RecordType> {
    if (!UUID.test(String(id))) throw new NotFoundException('Record type not found');
    const t = (await this.list(ctx, all, q)).find((x) => x.id === id);
    if (!t) throw new NotFoundException('Record type not found');
    return t;
  }

  private async cleanLinks(client: Q, id: string | null, raw: unknown): Promise<string[]> {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw) || raw.some((x) => typeof x !== 'string' || !UUID.test(x))) throw new BadRequestException('Choose record types from the list');
    const ids = [...new Set(raw as string[])].filter((x) => x !== id);
    if (!ids.length) return [];
    const found = (await client.query(`SELECT id FROM crm_record_types WHERE id = ANY($1::uuid[])`, [ids])).rows.length;
    if (found !== ids.length) throw new BadRequestException('One of the linked record types no longer exists');
    return ids;
  }

  private cleanStages(raw: unknown): { id?: string; name: string; color: string | null; semantic: (typeof SEMANTICS)[number] }[] {
    if (!Array.isArray(raw) || raw.length === 0) throw new BadRequestException('A record type needs at least one stage');
    if (raw.length > MAX_STAGES) throw new BadRequestException(`A record type can have at most ${MAX_STAGES} stages`);
    const seen = new Set<string>();
    const out = raw.map((s: any) => {
      const name = name60(s?.name, 'Every stage');
      if (seen.has(name.toLowerCase())) throw new BadRequestException(`There are two stages called “${name}”`);
      seen.add(name.toLowerCase());
      const color = s?.color === null || s?.color === undefined || s?.color === '' ? null : oneOf(s.color, COLORS, 'A stage colour');
      const semantic = oneOf(s?.semantic, SEMANTICS, 'A stage kind', 'open');
      if (s?.id !== undefined && s?.id !== null && (typeof s.id !== 'string' || !UUID.test(s.id))) throw new BadRequestException('A stage is not valid');
      return { id: s?.id ?? undefined, name, color, semantic };
    });
    // New items start in the first stage, so it is one people work in.
    if (out[0].semantic !== 'open') throw new BadRequestException('The first stage must be one people work in, not a final stage');
    return out;
  }

  async create(ctx: Ctx, body: Record<string, any>) {
    const name = name60(body?.name, 'The record type');
    const icon = oneOf(body?.icon, ICONS, 'The icon', 'file');
    const color = oneOf(body?.color, COLORS, 'The colour', 'info');
    const stages = body?.stages === undefined ? DEFAULT_STAGES.map((s) => ({ ...s })) : this.cleanStages(body.stages);
    try {
      const id = await this.db.transaction(async (client) => {
        // Locked so two admins adding types at once cannot both pass the limit.
        await client.query(`SELECT pg_advisory_xact_lock(hashtext('crm_record_types:' || $1))`, [ctx.tenantId]);
        const n = (await client.query(`SELECT count(*)::int AS n, COALESCE(max(position), 0) AS pos FROM crm_record_types`)).rows[0];
        if (n.n >= MAX_TYPES) {
          throw new HttpException({ statusCode: 402, limit: true, message: `A company can have at most ${MAX_TYPES} record types. Delete one to add another.` }, HttpStatus.PAYMENT_REQUIRED);
        }
        const links = await this.cleanLinks(client, null, body?.linked_type_ids);
        const row = (
          await client.query(
            `INSERT INTO crm_record_types (tenant_id, name, icon, color, has_products, link_contacts, link_companies, link_deals, linked_type_ids, position, created_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
            [ctx.tenantId, name, icon, color, bool(body?.has_products, false), bool(body?.link_contacts, true), bool(body?.link_companies, true), bool(body?.link_deals, true), links, n.pos + 1, ctx.userId ?? null]
          )
        ).rows[0];
        for (const [i, s] of stages.entries()) {
          await client.query(`INSERT INTO crm_record_type_stages (tenant_id, record_type_id, name, position, color, semantic) VALUES ($1, $2, $3, $4, $5, $6)`, [ctx.tenantId, row.id, s.name, i + 1, s.color, s.semantic]);
        }
        return row.id as string;
      }, ctx);
      return this.get(ctx, id, true);
    } catch (err) {
      if ((err as { code?: string }).code === '23505') throw new ConflictException(`A record type called “${name}” already exists`);
      throw err;
    }
  }

  async update(ctx: Ctx, id: string, body: Record<string, any>) {
    const cur = await this.get(ctx, id, true);
    const name = body?.name === undefined ? cur.name : name60(body.name, 'The record type');
    try {
      await this.db.transaction(async (client) => {
        const links = body?.linked_type_ids === undefined ? cur.linked_type_ids : await this.cleanLinks(client, id, body.linked_type_ids);
        await client.query(
          `UPDATE crm_record_types SET name = $2, icon = $3, color = $4, has_products = $5, link_contacts = $6, link_companies = $7, link_deals = $8, linked_type_ids = $9, updated_at = now() WHERE id = $1`,
          [
            id, name, oneOf(body?.icon, ICONS, 'The icon', cur.icon), oneOf(body?.color, COLORS, 'The colour', cur.color),
            bool(body?.has_products, cur.has_products), bool(body?.link_contacts, cur.link_contacts), bool(body?.link_companies, cur.link_companies), bool(body?.link_deals, cur.link_deals), links,
          ]
        );
      }, ctx);
    } catch (err) {
      if ((err as { code?: string }).code === '23505') throw new ConflictException(`A record type called “${name}” already exists`);
      throw err;
    }
    return this.get(ctx, id, true);
  }

  /** How many items a type holds, in use and in the recycle bin, so deleting it can say why not. */
  async usage(ctx: Ctx, id: string) {
    await this.get(ctx, id, true);
    return this.db.transaction(async (client) => {
      await showDeleted(client);
      await client.query(`SELECT set_config('app.system', 'on', true)`);
      const r = (await client.query(`SELECT count(*) FILTER (WHERE deleted_at IS NULL)::int AS live, count(*) FILTER (WHERE deleted_at IS NOT NULL)::int AS binned FROM crm_items WHERE record_type_id = $1`, [id])).rows[0];
      return { items: r.live as number, in_bin: r.binned as number };
    }, ctx);
  }

  /**
   * Deletes a type with its stages, fields, layouts, saved views and permissions. As with a pipeline, a type that still holds items
   * (in use or in the recycle bin) cannot be deleted: move them to the bin and empty it first.
   */
  async remove(ctx: Ctx, id: string) {
    const t = await this.get(ctx, id, true);
    const u = await this.usage(ctx, id);
    if (u.items + u.in_bin > 0) {
      const parts = [u.items ? `${u.items} item${u.items === 1 ? '' : 's'}` : '', u.in_bin ? `${u.in_bin} in the recycle bin` : ''].filter(Boolean).join(' and ');
      throw new ConflictException(`“${t.name}” still has ${parts}. Delete them and empty them from the recycle bin first.`);
    }
    await this.db.transaction(async (client) => {
      await client.query(`UPDATE crm_record_types SET linked_type_ids = array_remove(linked_type_ids, $1::uuid) WHERE $1::uuid = ANY(linked_type_ids)`, [id]);
      await client.query(`DELETE FROM crm_record_types WHERE id = $1`, [id]);
    }, ctx);
    return { deleted: true, name: t.name };
  }

  /**
   * Replaces a type's stages with the list sent, in order: stages with an id are kept (renamed, recoloured, moved), the rest are new.
   * A stage that is left out and still holds items needs `moves[stageId]`, a kept stage to move them to (items in the bin move too).
   */
  async saveStages(ctx: Ctx, id: string, body: { stages?: unknown; moves?: unknown }) {
    const cur = await this.get(ctx, id, true);
    const next = this.cleanStages(body?.stages);
    const moves = (body?.moves && typeof body.moves === 'object' ? body.moves : {}) as Record<string, unknown>;
    const known = new Set(cur.stages.map((s) => s.id));
    for (const s of next) if (s.id && !known.has(s.id)) throw new BadRequestException('One of the stages no longer exists. Reload and try again');
    await this.db.transaction(async (client) => {
      await showDeleted(client);
      // Stage work is company-wide: items the person cannot see still move with their stage.
      await client.query(`SELECT set_config('app.system', 'on', true)`);
      const kept = new Set(next.filter((s) => s.id).map((s) => s.id as string));
      const placed: string[] = [];
      for (const [i, s] of next.entries()) {
        if (s.id) {
          await client.query(`UPDATE crm_record_type_stages SET name = $2, position = $3, color = $4, semantic = $5 WHERE id = $1`, [s.id, s.name, i + 1, s.color, s.semantic]);
          placed.push(s.id);
        } else {
          placed.push((await client.query(`INSERT INTO crm_record_type_stages (tenant_id, record_type_id, name, position, color, semantic) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, [ctx.tenantId, id, s.name, i + 1, s.color, s.semantic])).rows[0].id);
        }
      }
      for (const gone of cur.stages.filter((s) => !kept.has(s.id))) {
        const n = (await client.query(`SELECT count(*)::int AS n FROM crm_items WHERE stage_id = $1`, [gone.id])).rows[0].n as number;
        if (n > 0) {
          const to = moves[gone.id];
          if (typeof to !== 'string' || !kept.has(to)) throw new BadRequestException(`“${gone.name}” has ${n} item${n === 1 ? '' : 's'}. Choose a stage to move ${n === 1 ? 'it' : 'them'} to.`);
          await client.query(`UPDATE crm_items SET stage_id = $2, updated_at = now() WHERE stage_id = $1`, [gone.id, to]);
        }
        // A custom field required at the removed stage is no longer required there.
        await client.query(`UPDATE custom_fields SET required_stages = array_remove(required_stages, $2) WHERE entity = $1 AND $2 = ANY(required_stages)`, [`type:${id}`, gone.id]);
        await client.query(`DELETE FROM crm_record_type_stages WHERE id = $1`, [gone.id]);
      }
      await client.query(`UPDATE crm_record_types SET updated_at = now() WHERE id = $1`, [id]);
      return placed;
    }, ctx);
    return this.get(ctx, id, true);
  }

  /** Each role's levels on one type, for its permissions screen. */
  async permissions(ctx: Ctx, id: string) {
    const t = await this.get(ctx, id, true);
    return this.db.transaction(async (client) => {
      const roles = (await client.query(`SELECT id, name, system_key, is_default FROM crm_roles ORDER BY (system_key IS NULL), name`)).rows;
      const perms = (await client.query(`SELECT role_id, action, level FROM crm_role_type_permissions WHERE record_type_id = $1`, [id])).rows;
      return {
        type: { id: t.id, name: t.name },
        roles: roles.map((r) => ({
          id: r.id as string,
          name: r.name as string,
          system_key: (r.system_key as string | null) ?? null,
          is_default: r.is_default as boolean,
          levels: Object.fromEntries(ACTIONS.map((a) => [a, (perms.find((p) => p.role_id === r.id && p.action === a)?.level ?? 'none') as Level])),
        })),
        actions: ACTIONS,
        levels: LEVELS,
      };
    }, ctx);
  }

  /** Sets levels: { roleId: { action: level } }. The Administrator role always allows everything. */
  async savePermissions(ctx: Ctx, id: string, body: { roles?: unknown }) {
    await this.get(ctx, id, true);
    const raw = body?.roles as Record<string, Record<string, string>> | undefined;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new BadRequestException('Send the levels of each role');
    await this.db.transaction(async (client: PoolClient) => {
      const roles = new Map((await client.query(`SELECT id, system_key FROM crm_roles`)).rows.map((r) => [r.id as string, r.system_key as string | null]));
      for (const [roleId, actions] of Object.entries(raw)) {
        if (!roles.has(roleId)) throw new BadRequestException('Choose roles from the list');
        if (roles.get(roleId) === 'administrator') throw new BadRequestException('The Administrator role always allows everything and cannot be changed');
        for (const [action, level] of Object.entries(actions ?? {})) {
          if (!(ACTIONS as readonly string[]).includes(action)) throw new BadRequestException(`Unknown action: ${action}`);
          if (!(LEVELS as readonly string[]).includes(level)) throw new BadRequestException(`Unknown level: ${level}`);
          if (YES_NO.includes(action as Action) && level !== 'none' && level !== 'all') throw new BadRequestException(`${action} is yes or no`);
          await client.query(
            `INSERT INTO crm_role_type_permissions (role_id, tenant_id, record_type_id, action, level) VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (role_id, record_type_id, action) DO UPDATE SET level = EXCLUDED.level`,
            [roleId, ctx.tenantId, id, action, level]
          );
        }
      }
    }, ctx);
    return this.permissions(ctx, id);
  }
}
