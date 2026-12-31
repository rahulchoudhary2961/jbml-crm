import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ACTIONS, CATALOG_RIGHTS, ENTITIES, LEVELS, RIGHTS, STAGED, STAGE_ACTIONS, VIEW_OF, switchesOf, type Action, type Entity, type Level, type Staged, type Switch } from '../common/access.js';
import { TASK_SWITCHES } from '../tasks/task-access.js';
import { DatabaseService } from '../database/database.service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Who = { tenantId: string; userId: string };
/** Adding, importing and exporting are yes or no; reading, editing and deleting reach none, own, shared or all records. */
const YES_NO: (Action | Switch)[] = ['add', 'import', 'export', 'automation', 'observer'];
/** What can be set for one pipeline of deals, and for one of the company's own record types, besides the six actions (137). */
const PIPELINE_ACTIONS: string[] = [...ACTIONS, 'move'];
const TYPE_ACTIONS: string[] = [...ACTIONS, 'move', 'automation', 'observer'];

/** Checks one level from the roles page. null (or "inherit") means "take my own setting off and follow the general answer again". */
function cleanLevel(action: string, allowed: readonly string[], level: unknown): Level | null {
  if (!allowed.includes(action)) throw new BadRequestException(`Unknown action: ${action}`);
  if (level === null || level === 'inherit') return null;
  if (typeof level !== 'string' || !(LEVELS as readonly string[]).includes(level)) throw new BadRequestException(`Unknown level: ${String(level)}`);
  if ((YES_NO as string[]).includes(action) && level !== 'none' && level !== 'all') throw new BadRequestException(`${action} is yes or no`);
  return level as Level;
}
function cleanMap<T>(raw: unknown, message: string): [string, T][] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new BadRequestException(message);
  return Object.entries(raw as Record<string, T>);
}
/** The task rights of a role (TSK-14) as they hold now: what is stored, or the default. */
const taskRights = (r: Record<string, any>) => Object.fromEntries(Object.entries(TASK_SWITCHES).map(([k, t]) => [k, r.system_key === 'administrator' || (r.rights?.[k] ?? t.default)]));
type Client = { query: (s: string, p?: unknown[]) => Promise<{ rows: any[] }> };
type Stage = { key: string; name: string; pipeline_id?: string; note?: 'payments' };

/**
 * Roles and permissions for CRM (ADM-05). The rules themselves live in the database (migration 035), where row-level
 * security applies them to every query; this service reads and edits them, and says what the signed-in person may do
 * so the screens can hide what they cannot use.
 */
@Injectable()
export class AccessService {
  constructor(private db: DatabaseService) {}

  /** What the signed-in person can do, for the screens (the server checks again on every request). */
  async me(ctx: Who) {
    const member = (await this.db.query(`SELECT role FROM tenant_members() WHERE id = $1`, [ctx.userId], ctx)).rows[0];
    const rows = (
      await this.db.query(
        `SELECT e AS entity, a AS action, crm_level(e, a) AS level FROM unnest($1::text[], $2::text[]) AS x(e, a)`,
        [ENTITIES.flatMap((e) => [...ACTIONS, ...switchesOf(e)].map(() => e)), ENTITIES.flatMap((e) => [...ACTIONS, ...switchesOf(e)])],
        ctx
      )
    ).rows as { entity: Entity; action: Action | Switch; level: Level }[];
    const levels: Record<string, Record<string, Level>> = {};
    for (const r of rows) (levels[r.entity] ??= {})[r.action] = r.level;
    const rights = (await this.db.query(`SELECT r AS right_name, crm_right(r) AS ok FROM unnest($1::text[]) r`, [Object.keys(RIGHTS)], ctx)).rows;
    const tasks = (await this.db.query(`SELECT r, task_right(r, d) AS ok FROM unnest($1::text[], $2::boolean[]) x(r, d)`, [Object.keys(TASK_SWITCHES), Object.values(TASK_SWITCHES).map((t) => t.default)], ctx)).rows;
    return {
      role: (member?.role as string) ?? 'member',
      levels,
      rights: Object.fromEntries([...rights, ...tasks.map((t) => ({ right_name: t.r, ok: t.ok }))].map((r) => [r.right_name as string, r.ok as boolean])),
    };
  }

  /** Every role with what it allows and who holds it, for the settings page. */
  async list(ctx: Who) {
    const roles = (await this.db.query(`SELECT id, name, system_key, is_default, rights FROM crm_roles ORDER BY (system_key IS NULL), name`, [], ctx)).rows;
    const perms = (await this.db.query(`SELECT role_id, entity, action, level FROM crm_role_permissions`, [], ctx)).rows;
    const members = (await this.db.query(`SELECT role_id, user_id FROM crm_role_members`, [], ctx)).rows;
    // Deal permissions that differ for one pipeline (CRM-36): only the overrides are stored; everything else follows the role's general deal level.
    const overrides = (await this.db.query(`SELECT role_id, pipeline_id, action, level FROM crm_role_pipeline_permissions`, [], ctx)).rows;
    const pipelines = (await this.db.query(`SELECT id, name, is_default FROM pipelines ORDER BY position, name`, [], ctx)).rows;
    // A company's own record types (CRM-47): each one's levels are its own, the same shape as a pipeline's overrides, but there is
    // no company-wide "item" level to fall back on (a type missing a row is "none" - crm_item_levels works the same way, 110).
    const typePerms = (await this.db.query(`SELECT role_id, record_type_id, action, level FROM crm_role_type_permissions`, [], ctx)).rows;
    const recordTypes = (await this.db.query(`SELECT id, name FROM crm_record_types ORDER BY position, name`, [], ctx)).rows;
    // Levels that differ while a record is in one stage (137): only the differences are stored.
    const stagePerms = (await this.db.query(`SELECT role_id, entity, stage, action, level FROM crm_role_stage_permissions`, [], ctx)).rows;
    const stages = await this.stages(this.dbClient(ctx));
    const people = (await this.db.query(`SELECT id, email, full_name, role, status FROM tenant_members() ORDER BY COALESCE(full_name, email)`, [], ctx)).rows;
    return {
      roles: roles.map((r) => ({
        id: r.id as string,
        name: r.name as string,
        system_key: (r.system_key as string | null) ?? null,
        is_default: r.is_default as boolean,
        rights: { ...taskRights(r), ...this.rightsNow(r.rights as Record<string, boolean>) },
        // move: null when it follows "edit"; automation and observer: what holds now.
        switches: Object.fromEntries(ENTITIES.map((e) => [e, Object.fromEntries(switchesOf(e).map((a) => {
          const own = (perms.find((p) => p.role_id === r.id && p.entity === e && p.action === a)?.level ?? null) as Level | null;
          return [a, a === 'move' ? own : (own ?? (a === 'automation' && r.rights?.automation === true ? 'all' : 'none'))];
        }))])) as Record<Entity, Partial<Record<Switch, Level | null>>>,
        stage_permissions: this.groupStages(stagePerms.filter((o) => o.role_id === r.id)),
        permissions: Object.fromEntries(ENTITIES.map((e) => [e, Object.fromEntries(ACTIONS.map((a) => [a, (perms.find((p) => p.role_id === r.id && p.entity === e && p.action === a)?.level ?? 'none') as Level]))])),
        pipeline_permissions: this.groupOverrides(overrides.filter((o) => o.role_id === r.id), 'pipeline_id'),
        type_permissions: this.groupOverrides(typePerms.filter((o) => o.role_id === r.id), 'record_type_id'),
        member_ids: members.filter((m) => m.role_id === r.id).map((m) => m.user_id as string),
      })),
      pipelines: pipelines.map((p) => ({ id: p.id as string, name: p.name as string, is_default: p.is_default as boolean })),
      record_types: recordTypes.map((t) => ({ id: t.id as string, name: t.name as string })),
      stages,
      stage_actions: STAGE_ACTIONS,
      people: people.map((p) => ({
        id: p.id as string,
        name: (p.full_name as string | null) || (p.email as string),
        email: p.email as string,
        company_role: p.role as string,
        active: p.status === 'active',
        // Owners and admins reach everything whatever roles they hold.
        role_ids: members.filter((m) => m.user_id === p.id).map((m) => m.role_id as string),
      })),
      entities: ENTITIES,
      actions: ACTIONS,
      levels: LEVELS,
      rights: RIGHTS,
      catalog_rights: CATALOG_RIGHTS,
      task_rights: Object.fromEntries(Object.entries(TASK_SWITCHES).map(([k, t]) => [k, t.label])),
    };
  }

  /** A role's rights as they hold: people arrange their own forms unless told not to, and whoever may change something may see it. */
  private rightsNow(stored: Record<string, boolean>): Record<string, boolean> {
    const views = Object.fromEntries(Object.entries(VIEW_OF).map(([view, edit]) => [view, stored[view] === true || stored[edit] === true]));
    return { ...stored, own_layout: stored.own_layout !== false, ...views };
  }

  /**
   * What one person of the company may do with all their roles added up (the "All employees" look of the roles page). The database answers
   * as that person, with the same functions that guard their own requests, so it cannot differ from what they really get.
   */
  async effective(ctx: Who, userId: string) {
    if (!UUID.test(String(userId))) throw new NotFoundException('Person not found');
    const person = (await this.db.query(`SELECT id, COALESCE(full_name, email) AS name, role, status FROM tenant_members() WHERE id = $1`, [userId], ctx)).rows[0];
    if (!person) throw new NotFoundException('Person not found');
    const everything = person.role === 'owner' || person.role === 'admin';
    const held = (await this.db.query(`SELECT r.id, r.name FROM crm_roles r JOIN crm_role_members m ON m.role_id = r.id WHERE m.user_id = $1 ORDER BY r.name`, [userId], ctx)).rows;
    const roles = held.length ? held : (await this.db.query(`SELECT id, name FROM crm_roles WHERE is_default`, [], ctx)).rows;
    const as: Who = { tenantId: ctx.tenantId, userId };
    const pairs = ENTITIES.flatMap((e) => [...ACTIONS, ...switchesOf(e)].map((a) => [e, a] as const));
    const base = (
      await this.db.query(`SELECT e AS entity, a AS action, crm_base_level(e, a) AS level FROM unnest($1::text[], $2::text[]) AS x(e, a)`, [pairs.map((p) => p[0]), pairs.map((p) => p[1])], as)
    ).rows;
    const levels: Record<string, Record<string, Level>> = {};
    for (const r of base) (levels[r.entity] ??= {})[r.action] = r.level as Level;
    const rights = (await this.db.query(`SELECT r AS key, crm_right(r) AS ok FROM unnest($1::text[]) r`, [Object.keys(RIGHTS)], as)).rows;
    const tasks = (await this.db.query(`SELECT r AS key, task_right(r, d) AS ok FROM unnest($1::text[], $2::boolean[]) x(r, d)`, [Object.keys(TASK_SWITCHES), Object.values(TASK_SWITCHES).map((t) => t.default)], as)).rows;
    const groups = async (fn: 'crm_deal_levels' | 'crm_item_levels', col: 'pipeline_id' | 'record_type_id', actions: string[]) =>
      this.groupOverrides((await this.db.query(`SELECT a AS action, l.${col}, l.level FROM unnest($1::text[]) a CROSS JOIN LATERAL ${fn}(a) l`, [actions], as)).rows, col);
    const pipelines = await groups('crm_deal_levels', 'pipeline_id', PIPELINE_ACTIONS);
    const types = await groups('crm_item_levels', 'record_type_id', TYPE_ACTIONS);
    // Only the stages where one of the roles differs; everywhere else the levels above hold.
    const kinds = ['lead', 'deal', 'document'].flatMap((k) => STAGE_ACTIONS.map((a) => [k, a] as const));
    const byStage = (await this.db.query(`SELECT a AS action, crm_stage_levels(k, a) AS levels FROM unnest($1::text[], $2::text[]) AS x(k, a)`, [kinds.map((k) => k[0]), kinds.map((k) => k[1])], as)).rows;
    const known = await this.stages(this.dbClient(ctx));
    const stages: Record<string, Record<string, Record<string, Level>>> = {};
    for (const entity of STAGED) {
      for (const s of known[entity]) {
        for (const [i, r] of byStage.entries()) {
          const level = (kinds[i][0] === entity || (kinds[i][0] === 'document' && (entity === 'quote' || entity === 'invoice'))) && (r.levels as Record<string, Level> | null)?.[s.key];
          if (level) ((stages[entity] ??= {})[s.key] ??= {})[r.action as string] = level;
        }
      }
    }
    return {
      person: { id: person.id as string, name: person.name as string, company_role: person.role as string, active: person.status === 'active' },
      everything,
      from_default: held.length === 0 && !everything,
      roles: roles.map((r) => ({ id: r.id as string, name: r.name as string })),
      levels,
      rights: Object.fromEntries([...rights, ...tasks].map((r) => [r.key as string, r.ok as boolean])),
      pipelines,
      types,
      stages,
    };
  }

  private groupOverrides(rows: Record<string, unknown>[], key: 'pipeline_id' | 'record_type_id') {
    const out: Record<string, Record<string, Level>> = {};
    for (const o of rows) (out[o[key] as string] ??= {})[o.action as string] = o.level as Level;
    return out;
  }

  private groupStages(rows: Record<string, unknown>[]) {
    const out: Record<string, Record<string, Record<string, Level>>> = {};
    for (const o of rows) ((out[o.entity as string] ??= {})[o.stage as string] ??= {})[o.action as string] = o.level as Level;
    return out;
  }

  private dbClient(ctx: Who): Client {
    return { query: (s, p) => this.db.query(s, p ?? [], ctx) };
  }

  /** The stages a role can have its own levels for, as the pages name them. A closed deal is in its pipeline's Won or Lost. */
  private async stages(client: Client): Promise<Record<Staged, Stage[]>> {
    const leads = (await client.query(`SELECT code AS key, name FROM lead_stages ORDER BY position, name`)).rows as Stage[];
    const deals = (await client.query(`SELECT s.id AS key, s.name, s.pipeline_id FROM pipeline_stages s JOIN pipelines p ON p.id = s.pipeline_id ORDER BY s.position, s.name`)).rows as Stage[];
    const pipelines = (await client.query(`SELECT id FROM pipelines ORDER BY is_default DESC, name`)).rows;
    const documents = (await client.query(`SELECT id AS key, name, kind, code FROM document_stages ORDER BY position, name`)).rows;
    const of = (kind: string): Stage[] => documents.filter((d) => d.kind === kind).map((d) => ({ key: d.key, name: d.name, ...(kind === 'invoice' && d.code === 'paid' ? { note: 'payments' as const } : {}) }));
    return {
      lead: leads,
      deal: pipelines.flatMap((p) => [
        ...deals.filter((d) => d.pipeline_id === p.id),
        { key: `${p.id}:won`, name: 'Won', pipeline_id: p.id as string },
        { key: `${p.id}:lost`, name: 'Lost', pipeline_id: p.id as string },
      ]),
      quote: of('quote'),
      invoice: of('invoice'),
    };
  }

  private cleanName(raw: unknown): string {
    const name = typeof raw === 'string' ? raw.trim() : '';
    if (!name) throw new BadRequestException('Give the role a name');
    if (name.length > 60) throw new BadRequestException('Role names are at most 60 characters');
    return name;
  }

  private async role(client: { query: (s: string, p?: unknown[]) => Promise<{ rows: any[] }> }, id: string) {
    if (!UUID.test(String(id))) throw new NotFoundException('Role not found');
    const r = (await client.query(`SELECT id, name, system_key, is_default FROM crm_roles WHERE id = $1 FOR UPDATE`, [id])).rows[0];
    if (!r) throw new NotFoundException('Role not found');
    return r as { id: string; name: string; system_key: string | null; is_default: boolean };
  }

  /** A new role, starting from a copy of another (or from nothing). */
  async create(ctx: Who, body: { name?: unknown; copy_from?: unknown }) {
    const name = this.cleanName(body?.name);
    return this.db
      .transaction(async (client) => {
        const row = (await client.query(`INSERT INTO crm_roles (tenant_id, name) VALUES ($1, $2) RETURNING id`, [ctx.tenantId, name])).rows[0];
        if (body?.copy_from) {
          const from = await this.role(client, String(body.copy_from));
          await client.query(
            `INSERT INTO crm_role_permissions (role_id, tenant_id, entity, action, level) SELECT $1, tenant_id, entity, action, level FROM crm_role_permissions WHERE role_id = $2`,
            [row.id, from.id]
          );
          await client.query(
            `INSERT INTO crm_role_pipeline_permissions (role_id, tenant_id, pipeline_id, action, level) SELECT $1, tenant_id, pipeline_id, action, level FROM crm_role_pipeline_permissions WHERE role_id = $2`,
            [row.id, from.id]
          );
          // The role's levels on each of the company's own record types (CRM-47).
          await client.query(
            `INSERT INTO crm_role_type_permissions (role_id, tenant_id, record_type_id, action, level) SELECT $1, tenant_id, record_type_id, action, level FROM crm_role_type_permissions WHERE role_id = $2`,
            [row.id, from.id]
          );
          await client.query(
            `INSERT INTO crm_role_stage_permissions (role_id, tenant_id, entity, pipeline_id, stage, action, level) SELECT $1, tenant_id, entity, pipeline_id, stage, action, level FROM crm_role_stage_permissions WHERE role_id = $2`,
            [row.id, from.id]
          );
          await client.query(`UPDATE crm_roles SET rights = (SELECT rights FROM crm_roles WHERE id = $2) WHERE id = $1`, [row.id, from.id]);
        }
        return row.id as string;
      }, ctx)
      .catch((e) => {
        if (e?.code === '23505') throw new ConflictException('A role with this name already exists');
        throw e;
      })
      .then(async () => this.list(ctx));
  }

  /** Renames a role and sets what it allows. The Administrator role cannot be changed. */
  async update(ctx: Who, id: string, body: { name?: unknown; permissions?: unknown; rights?: unknown; pipeline_permissions?: unknown; type_permissions?: unknown; stage_permissions?: unknown }) {
    await this.db
      .transaction(async (client) => {
        const role = await this.role(client, id);
        if (role.system_key === 'administrator') throw new BadRequestException('The Administrator role always allows everything and cannot be changed');
        if (body?.name !== undefined) {
          if (role.system_key) throw new BadRequestException('The starting roles keep their names');
          await client.query(`UPDATE crm_roles SET name = $2, updated_at = now() WHERE id = $1`, [id, this.cleanName(body.name)]);
        }
        // Before the levels: changing the general automation right clears the separate answers, which the levels below may then set again.
        if (body?.rights !== undefined) {
          const clean: Record<string, boolean> = {};
          for (const [k, v] of cleanMap<unknown>(body.rights, 'Rights are not valid')) {
            if (!(k in RIGHTS || k in TASK_SWITCHES)) throw new BadRequestException(`Unknown right: ${k}`);
            clean[k] = v === true;
          }
          const stored = (await client.query(`SELECT rights FROM crm_roles WHERE id = $1`, [id])).rows[0].rights as Record<string, boolean>;
          // A right left out is off, except these, which must not change behind the back of a caller that does not name them.
          for (const k of ['own_layout', 'automation', ...Object.keys(VIEW_OF), ...CATALOG_RIGHTS, ...Object.keys(TASK_SWITCHES)]) if (!(k in clean) && k in stored) clean[k] = stored[k];
          // The general automation right answers for every kind of record that has no answer of its own. Changing it is meant for all of them.
          if ((clean.automation === true) !== (stored.automation === true)) {
            await client.query(`DELETE FROM crm_role_permissions WHERE role_id = $1 AND action = 'automation'`, [id]);
            await client.query(`DELETE FROM crm_role_type_permissions WHERE role_id = $1 AND action = 'automation'`, [id]);
          }
          await client.query(`UPDATE crm_roles SET rights = $2::jsonb, updated_at = now() WHERE id = $1`, [id, JSON.stringify(clean)]);
        }
        if (body?.permissions !== undefined) {
          for (const [entity, actions] of cleanMap<Record<string, unknown>>(body.permissions, 'Permissions are not valid')) {
            if (!(ENTITIES as readonly string[]).includes(entity)) throw new BadRequestException(`Unknown kind of record: ${entity}`);
            const switches: string[] = switchesOf(entity as Entity);
            for (const [action, raw] of Object.entries(actions ?? {})) {
              const level = cleanLevel(action, [...ACTIONS, ...switches], raw);
              if (level === null) {
                // Only a switch has something to follow; the six actions always have a level of their own.
                if (!switches.includes(action)) throw new BadRequestException(`Choose a level for ${action}`);
                await client.query(`DELETE FROM crm_role_permissions WHERE role_id = $1 AND entity = $2 AND action = $3`, [id, entity, action]);
                continue;
              }
              await client.query(
                `INSERT INTO crm_role_permissions (role_id, tenant_id, entity, action, level) VALUES ($1, $2, $3, $4, $5)
                 ON CONFLICT (role_id, entity, action) DO UPDATE SET level = EXCLUDED.level`,
                [id, ctx.tenantId, entity, action, level]
              );
            }
          }
          await client.query(`UPDATE crm_roles SET updated_at = now() WHERE id = $1`, [id]);
        }
        if (body?.pipeline_permissions !== undefined) {
          // { pipelineId: { action: level | null } }; null (or "inherit") takes the override off, so the role's general deal level applies again.
          const pp = cleanMap<Record<string, unknown>>(body.pipeline_permissions, 'Pipeline permissions are not valid');
          const known = new Set((await client.query(`SELECT id FROM pipelines`)).rows.map((x) => x.id as string));
          for (const [pipelineId, actions] of pp) {
            if (!UUID.test(pipelineId) || !known.has(pipelineId)) throw new BadRequestException('Choose pipelines from the list');
            for (const [action, raw] of Object.entries(actions ?? {})) {
              const level = cleanLevel(action, PIPELINE_ACTIONS, raw);
              if (level === null) {
                await client.query(`DELETE FROM crm_role_pipeline_permissions WHERE role_id = $1 AND pipeline_id = $2 AND action = $3`, [id, pipelineId, action]);
                continue;
              }
              await client.query(
                `INSERT INTO crm_role_pipeline_permissions (role_id, tenant_id, pipeline_id, action, level) VALUES ($1, $2, $3, $4, $5)
                 ON CONFLICT (role_id, pipeline_id, action) DO UPDATE SET level = EXCLUDED.level`,
                [id, ctx.tenantId, pipelineId, action, level]
              );
            }
          }
          await client.query(`UPDATE crm_roles SET updated_at = now() WHERE id = $1`, [id]);
        }
        if (body?.type_permissions !== undefined) {
          // { recordTypeId: { action: level | null } } (CRM-47): a record type has no company-wide level to fall back on, so null
          // just means "none" (the row is removed, and crm_item_levels already treats a missing row as none). For the two switches it means
          // "follow": move follows edit, automation follows the role's general right.
          const tp = cleanMap<Record<string, unknown>>(body.type_permissions, 'Record type permissions are not valid');
          const known = new Set((await client.query(`SELECT id FROM crm_record_types`)).rows.map((x) => x.id as string));
          for (const [typeId, actions] of tp) {
            if (!UUID.test(typeId) || !known.has(typeId)) throw new BadRequestException('Choose record types from the list');
            for (const [action, raw] of Object.entries(actions ?? {})) {
              const level = cleanLevel(action, TYPE_ACTIONS, raw);
              if (level === null) {
                await client.query(`DELETE FROM crm_role_type_permissions WHERE role_id = $1 AND record_type_id = $2 AND action = $3`, [id, typeId, action]);
                continue;
              }
              await client.query(
                `INSERT INTO crm_role_type_permissions (role_id, tenant_id, record_type_id, action, level) VALUES ($1, $2, $3, $4, $5)
                 ON CONFLICT (role_id, record_type_id, action) DO UPDATE SET level = EXCLUDED.level`,
                [id, ctx.tenantId, typeId, action, level]
              );
            }
          }
          await client.query(`UPDATE crm_roles SET updated_at = now() WHERE id = $1`, [id]);
        }
        if (body?.stage_permissions !== undefined) {
          // { entity: { stage: { action: level | null } } }; null takes the stage's own rule off, so the pipeline's or general level applies.
          const known = await this.stages(client);
          for (const [entity, byStage] of cleanMap<Record<string, Record<string, unknown>>>(body.stage_permissions, 'Stage permissions are not valid')) {
            if (!(STAGED as readonly string[]).includes(entity)) throw new BadRequestException(`This kind of record has no stages to set: ${entity}`);
            for (const [key, actions] of Object.entries(byStage ?? {})) {
              const stage = known[entity as Staged].find((s) => s.key === key);
              if (!stage) throw new BadRequestException('Choose stages from the list');
              for (const [action, raw] of Object.entries(actions ?? {})) {
                const level = cleanLevel(action, STAGE_ACTIONS, raw);
                if (level === null) {
                  await client.query(`DELETE FROM crm_role_stage_permissions WHERE role_id = $1 AND entity = $2 AND stage = $3 AND action = $4`, [id, entity, key, action]);
                  continue;
                }
                await client.query(
                  `INSERT INTO crm_role_stage_permissions (role_id, tenant_id, entity, pipeline_id, stage, action, level) VALUES ($1, $2, $3, $4, $5, $6, $7)
                   ON CONFLICT (role_id, entity, stage, action) DO UPDATE SET level = EXCLUDED.level`,
                  [id, ctx.tenantId, entity, stage.pipeline_id ?? null, key, action, level]
                );
              }
            }
          }
          await client.query(`UPDATE crm_roles SET updated_at = now() WHERE id = $1`, [id]);
        }
      }, ctx)
      .catch((e) => {
        if (e?.code === '23505') throw new ConflictException('A role with this name already exists');
        throw e;
      });
    return this.list(ctx);
  }

  /** Deletes a custom role; the people who held it fall back to their other roles, or to the default role. */
  async remove(ctx: Who, id: string) {
    await this.db.transaction(async (client) => {
      const role = await this.role(client, id);
      if (role.system_key) throw new BadRequestException('The starting roles cannot be deleted');
      if (role.is_default) throw new BadRequestException('Choose another default role first');
      await client.query(`DELETE FROM crm_roles WHERE id = $1`, [id]);
    }, ctx);
    return this.list(ctx);
  }

  /** The role new people start with, and anyone with no role of their own. */
  async setDefault(ctx: Who, id: string) {
    await this.db.transaction(async (client) => {
      const role = await this.role(client, id);
      if (role.system_key === 'administrator') throw new BadRequestException('New people cannot start as administrators');
      await client.query(`UPDATE crm_roles SET is_default = false WHERE is_default AND id <> $1`, [id]);
      await client.query(`UPDATE crm_roles SET is_default = true WHERE id = $1`, [id]);
    }, ctx);
    return this.list(ctx);
  }

  /** Sets the roles one person holds (none means the default role). */
  async setMemberRoles(ctx: Who, userId: string, roleIds: unknown) {
    if (!UUID.test(String(userId))) throw new NotFoundException('Person not found');
    if (!Array.isArray(roleIds) || roleIds.some((r) => typeof r !== 'string' || !UUID.test(r))) throw new BadRequestException('Choose roles from the list');
    const ids = [...new Set(roleIds as string[])];
    await this.db.transaction(async (client) => {
      if ((await client.query(`SELECT 1 FROM tenant_members() WHERE id = $1`, [userId])).rows.length === 0) throw new NotFoundException('Person not found');
      if (ids.length) {
        const found = (await client.query(`SELECT count(*)::int AS n FROM crm_roles WHERE id = ANY($1::uuid[])`, [ids])).rows[0].n;
        if (found !== ids.length) throw new BadRequestException('Choose roles from the list');
      }
      await client.query(`DELETE FROM crm_role_members WHERE user_id = $1`, [userId]);
      for (const id of ids) await client.query(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [ctx.tenantId, id, userId]);
    }, ctx);
    return this.list(ctx);
  }
}
