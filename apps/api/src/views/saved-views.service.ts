import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service.js';

type Ctx = { tenantId: string; userId: string };
export type Entity = 'leads' | 'deals' | 'contacts' | 'companies' | 'quotes' | 'invoices' | 'tasks' | `type:${string}`;
type ListEntity = Exclude<Entity, `type:${string}`>;
const TYPE_ENTITY = /^type:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** What each list may store in a view. Anything else is dropped, so a view can never smuggle data. */
const SPEC: Record<ListEntity, { filters: readonly string[]; columns: readonly string[] }> = {
  leads: {
    filters: ['tab', 'search', 'status', 'source', 'owner', 'from', 'to', 'counter', 'excluded', 'repeat', 'value_min', 'value_max', 'created_by', 'updated_by', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'web_form', 'sort', 'dir'],
    columns: ['phone', 'email', 'company', 'source', 'status', 'owner', 'city', 'value', 'created', 'activity', 'created_by', 'updated_by', 'utm_source', 'utm_medium', 'utm_campaign'],
  },
  deals: {
    filters: ['pipeline_id', 'status', 'search', 'owner', 'stage', 'close_from', 'close_to', 'counter', 'repeat', 'sort', 'dir'],
    columns: ['company', 'contact', 'stage', 'value', 'probability', 'owner', 'close', 'source', 'updated'],
  },
  contacts: {
    filters: ['search', 'owner', 'company_id', 'source', 'from', 'to', 'sort', 'dir'],
    columns: ['company', 'title', 'email', 'phone', 'source', 'owner', 'created'],
  },
  companies: {
    filters: ['search', 'owner', 'industry', 'company_type', 'company_size', 'state_code', 'from', 'to', 'sort', 'dir'],
    columns: ['gstin', 'industry', 'type', 'size', 'state', 'phone', 'email', 'people', 'owner', 'created'],
  },
  quotes: {
    filters: ['search', 'status', 'owner', 'seller', 'from', 'to', 'sort', 'dir'],
    columns: ['client', 'date', 'valid_until', 'total', 'status', 'owner', 'seller', 'created'],
  },
  invoices: {
    filters: ['search', 'status', 'payment', 'owner', 'seller', 'from', 'to', 'sort', 'dir'],
    columns: ['client', 'date', 'due', 'total', 'status', 'payment', 'owner', 'seller', 'created'],
  },
  tasks: {
    filters: ['view', 'filter', 'search', 'status', 'priority', 'responsible', 'creator', 'helper', 'watcher', 'project_id', 'tag', 'due', 'due_from', 'due_to', 'created_from', 'created_to', 'done_from', 'done_to', 'related_type', 'flow_id', 'timer', 'favourite', 'sort', 'dir'],
    columns: ['responsible', 'creator', 'project', 'deadline', 'priority', 'status', 'time', 'tags', 'created', 'activity', 'completed', 'record'],
  },
};
/** The list of a company's own record type (CRM-47): one spec for every type. */
const ITEM_SPEC = { filters: ['search', 'stage', 'owner', 'from', 'to', 'sort', 'dir'], columns: ['stage', 'owner', 'amount', 'created', 'updated'] } as const;
const specOf = (e: Entity) => (TYPE_ENTITY.test(e) ? ITEM_SPEC : SPEC[e as ListEntity]);
const MAX_VIEWS = 50;
const MINE = `user_id = NULLIF(current_setting('app.user_id', true), '')::uuid`;
/** A view given to everyone opens by default only for the person who keeps it. */
const COLUMNS = `id, entity, name, filters, columns, layout, is_default AND ${MINE} AS is_default, is_public, ${MINE} AS is_mine, created_at, updated_at`;

const LAYOUTS = ['list', 'board', 'activities', 'planner', 'calendar'] as const;
function cleanLayout(v: unknown): (typeof LAYOUTS)[number] {
  return (LAYOUTS as readonly unknown[]).includes(v) ? (v as (typeof LAYOUTS)[number]) : 'list';
}

export function cleanEntity(v: unknown): Entity {
  if (typeof v !== 'string' || !(v in SPEC || TYPE_ENTITY.test(v))) throw new BadRequestException(`entity must be one of: ${Object.keys(SPEC).join(', ')}, or a record type`);
  return v as Entity;
}

/** A custom field (ADM-13) can be a view's filter or column; the code is checked again when the list uses it. */
const CUSTOM_CODE = /^cf_[0-9a-f]{10}$/;

function cleanFilters(entity: Entity, v: unknown): Record<string, string> {
  if (v === undefined || v === null) return {};
  if (typeof v !== 'object' || Array.isArray(v)) throw new BadRequestException('filters must be an object');
  const out: Record<string, string> = {};
  for (const key of specOf(entity).filters) {
    const value = (v as Record<string, unknown>)[key];
    if (value === undefined || value === null || value === '') continue;
    if (typeof value !== 'string') throw new BadRequestException(`Filter ${key} must be text`);
    out[key] = value.slice(0, 200);
  }
  for (const [key, value] of Object.entries(v as Record<string, unknown>)) {
    if (!CUSTOM_CODE.test(key) || value === undefined || value === null || value === '') continue;
    if (typeof value !== 'string') throw new BadRequestException(`Filter ${key} must be text`);
    out[key] = value.slice(0, 200);
  }
  return out;
}

function cleanColumns(entity: Entity, v: unknown): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new BadRequestException('columns must be a list');
  const allowed: readonly string[] = specOf(entity).columns;
  return [...new Set(v.filter((c): c is string => typeof c === 'string' && allowed.includes(c) || CUSTOM_CODE.test(c)))];
}

function cleanName(v: unknown): string {
  const name = typeof v === 'string' ? v.trim() : '';
  if (!name) throw new BadRequestException('Give the view a name');
  if (name.length > 60) throw new BadRequestException('Keep the view name under 60 characters');
  return name;
}

/**
 * Saved views of every list (CRM-03, TSK-16). Each person keeps their own; RLS means one person never reads or changes another's.
 * An admin can give a view to everyone: all may use it, only admins change or delete it.
 */
@Injectable()
export class SavedViewsService {
  constructor(private db: DatabaseService) {}

  async list(ctx: Ctx, entity: Entity) {
    const r = await this.db.query(
      `SELECT ${COLUMNS} FROM saved_views WHERE entity = $1 ORDER BY is_default DESC, is_public, lower(name)`,
      [entity],
      ctx
    );
    return r.rows;
  }

  private async clearDefault(client: PoolClient, entity: Entity, exceptId: string | null) {
    await client.query(`UPDATE saved_views SET is_default = false WHERE entity = $1 AND is_default AND ${MINE} AND id IS DISTINCT FROM $2`, [entity, exceptId]);
  }

  async create(ctx: Ctx, body: { entity?: unknown; name?: unknown; filters?: unknown; columns?: unknown; layout?: unknown; is_default?: unknown }) {
    const entity = cleanEntity(body?.entity);
    const name = cleanName(body.name);
    const layout = cleanLayout(body.layout);
    const isDefault = body.is_default === true;
    return this.db.transaction(async (client) => {
      const count = (await client.query(`SELECT count(*)::int AS n FROM saved_views WHERE entity = $1 AND ${MINE}`, [entity])).rows[0].n as number;
      if (count >= MAX_VIEWS) throw new BadRequestException(`You can keep up to ${MAX_VIEWS} views per list. Delete one first.`);
      if (isDefault) await this.clearDefault(client, entity, null);
      try {
        const r = await client.query(
          `INSERT INTO saved_views (tenant_id, user_id, entity, name, filters, columns, layout, is_default)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${COLUMNS}`,
          [ctx.tenantId, ctx.userId, entity, name, JSON.stringify(cleanFilters(entity, body.filters)), cleanColumns(entity, body.columns), layout, isDefault]
        );
        return r.rows[0];
      } catch (err) {
        if ((err as { code?: string }).code === '23505') throw new ConflictException(`You already have a view called “${name}”`);
        throw err;
      }
    }, ctx);
  }

  async update(ctx: Ctx, id: string, body: { name?: unknown; filters?: unknown; columns?: unknown; layout?: unknown; is_default?: unknown; is_public?: unknown }) {
    return this.db.transaction(async (client) => {
      const cur = (await client.query(`SELECT id, entity, is_public, ${MINE} AS is_mine FROM saved_views WHERE id = $1`, [id])).rows[0];
      if (!cur) throw new NotFoundException('View not found');
      const admin = (await client.query(`SELECT task_is_admin() AS ok`)).rows[0].ok === true;
      if ((cur.is_public || body?.is_public !== undefined) && !admin) throw new ForbiddenException('Only an admin can change a view that everyone has');
      if (body?.is_default !== undefined && !cur.is_mine) throw new ForbiddenException('Only your own view can open by default');
      const entity = cur.entity as Entity;
      const sets: string[] = [];
      const vals: unknown[] = [id];
      const set = (col: string, v: unknown) => {
        vals.push(v);
        sets.push(`${col} = $${vals.length}`);
      };
      if (body?.name !== undefined) set('name', cleanName(body.name));
      if (body?.filters !== undefined) set('filters', JSON.stringify(cleanFilters(entity, body.filters)));
      if (body?.columns !== undefined) set('columns', cleanColumns(entity, body.columns));
      if (body?.layout !== undefined) set('layout', cleanLayout(body.layout));
      if (body?.is_default !== undefined) {
        if (body.is_default === true) await this.clearDefault(client, entity, id);
        set('is_default', body.is_default === true);
      }
      if (body?.is_public !== undefined) set('is_public', body.is_public === true);
      if (sets.length === 0) throw new BadRequestException('Nothing to change');
      try {
        const r = await client.query(`UPDATE saved_views SET ${sets.join(', ')}, updated_at = now() WHERE id = $1 RETURNING ${COLUMNS}`, vals);
        return r.rows[0];
      } catch (err) {
        if ((err as { code?: string }).code === '23505') throw new ConflictException('You already have a view with that name');
        throw err;
      }
    }, ctx);
  }

  async remove(ctx: Ctx, id: string) {
    const r = await this.db.query(`DELETE FROM saved_views WHERE id = $1 RETURNING id`, [id], ctx);
    if (r.rows.length === 0 && (await this.db.query(`SELECT 1 FROM saved_views WHERE id = $1`, [id], ctx)).rows.length) throw new ForbiddenException('Only an admin can delete a view that everyone has');
    if (r.rows.length === 0) throw new NotFoundException('View not found');
    return { deleted: true };
  }
}
