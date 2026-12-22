import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ACTIONS, ENTITIES, LEVELS, RIGHTS, type Action, type Entity, type Level } from '../common/access.js';
import { DatabaseService } from '../database/database.service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Who = { tenantId: string; userId: string };
/** Adding, importing and exporting are yes or no; reading, editing and deleting reach none, own, shared or all records. */
const YES_NO: Action[] = ['add', 'import', 'export'];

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
        `SELECT e AS entity, a AS action, crm_level(e, a) AS level FROM unnest($1::text[]) e CROSS JOIN unnest($2::text[]) a`,
        [[...ENTITIES], [...ACTIONS]],
        ctx
      )
    ).rows as { entity: Entity; action: Action; level: Level }[];
    const levels: Record<string, Record<string, Level>> = {};
    for (const r of rows) (levels[r.entity] ??= {})[r.action] = r.level;
    const rights = (await this.db.query(`SELECT r AS right_name, crm_right(r) AS ok FROM unnest($1::text[]) r`, [Object.keys(RIGHTS)], ctx)).rows;
    return {
      role: (member?.role as string) ?? 'member',
      levels,
      rights: Object.fromEntries(rights.map((r) => [r.right_name as string, r.ok as boolean])),
    };
  }

  /** Every role with what it allows and who holds it, for the settings page. */
  async list(ctx: Who) {
    const roles = (await this.db.query(`SELECT id, name, system_key, is_default, rights FROM crm_roles ORDER BY (system_key IS NULL), name`, [], ctx)).rows;
    const perms = (await this.db.query(`SELECT role_id, entity, action, level FROM crm_role_permissions`, [], ctx)).rows;
    const members = (await this.db.query(`SELECT role_id, user_id FROM crm_role_members`, [], ctx)).rows;
    // Deal permissions that differ for one pipeline (CRM-36): only the overrides are stored; everything else follows the role's general deal level.
    const overrides = (await this.db.query(`SELECT role_id, pipeline_id, action, level FROM crm_role_pipeline_permissions`, [], ctx)).rows;
    const pipelines = (await this.db.query(`SELECT id, name, is_default FROM pipelines ORDER BY is_default DESC, name`, [], ctx)).rows;
    // A company's own record types (CRM-47): each one's levels are its own, the same shape as a pipeline's overrides, but there is
    // no company-wide "item" level to fall back on (a type missing a row is "none" - crm_item_levels works the same way, 110).
    const typePerms = (await this.db.query(`SELECT role_id, record_type_id, action, level FROM crm_role_type_permissions`, [], ctx)).rows;
    const recordTypes = (await this.db.query(`SELECT id, name FROM crm_record_types ORDER BY position, name`, [], ctx)).rows;
    const people = (await this.db.query(`SELECT id, email, full_name, role, status FROM tenant_members() ORDER BY COALESCE(full_name, email)`, [], ctx)).rows;
    return {
      roles: roles.map((r) => ({
        id: r.id as string,
        name: r.name as string,
        system_key: (r.system_key as string | null) ?? null,
        is_default: r.is_default as boolean,
        rights: r.rights as Record<string, boolean>,
        permissions: Object.fromEntries(ENTITIES.map((e) => [e, Object.fromEntries(ACTIONS.map((a) => [a, (perms.find((p) => p.role_id === r.id && p.entity === e && p.action === a)?.level ?? 'none') as Level]))])),
        pipeline_permissions: this.groupOverrides(overrides.filter((o) => o.role_id === r.id), 'pipeline_id'),
        type_permissions: this.groupOverrides(typePerms.filter((o) => o.role_id === r.id), 'record_type_id'),
        member_ids: members.filter((m) => m.role_id === r.id).map((m) => m.user_id as string),
      })),
      pipelines: pipelines.map((p) => ({ id: p.id as string, name: p.name as string, is_default: p.is_default as boolean })),
      record_types: recordTypes.map((t) => ({ id: t.id as string, name: t.name as string })),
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
    };
  }

  private groupOverrides(rows: Record<string, unknown>[], key: 'pipeline_id' | 'record_type_id') {
    const out: Record<string, Record<string, Level>> = {};
    for (const o of rows) (out[o[key] as string] ??= {})[o.action as string] = o.level as Level;
    return out;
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
  async update(ctx: Who, id: string, body: { name?: unknown; permissions?: unknown; rights?: unknown; pipeline_permissions?: unknown; type_permissions?: unknown }) {
    await this.db
      .transaction(async (client) => {
        const role = await this.role(client, id);
        if (role.system_key === 'administrator') throw new BadRequestException('The Administrator role always allows everything and cannot be changed');
        if (body?.name !== undefined) {
          if (role.system_key) throw new BadRequestException('The starting roles keep their names');
          await client.query(`UPDATE crm_roles SET name = $2, updated_at = now() WHERE id = $1`, [id, this.cleanName(body.name)]);
        }
        if (body?.permissions !== undefined) {
          const p = body.permissions as Record<string, Record<string, string>>;
          if (!p || typeof p !== 'object') throw new BadRequestException('Permissions are not valid');
          for (const [entity, actions] of Object.entries(p)) {
            if (!(ENTITIES as readonly string[]).includes(entity)) throw new BadRequestException(`Unknown kind of record: ${entity}`);
            for (const [action, level] of Object.entries(actions ?? {})) {
              if (!(ACTIONS as readonly string[]).includes(action)) throw new BadRequestException(`Unknown action: ${action}`);
              if (!(LEVELS as readonly string[]).includes(level)) throw new BadRequestException(`Unknown level: ${level}`);
              if (YES_NO.includes(action as Action) && level !== 'none' && level !== 'all') throw new BadRequestException(`${action} is yes or no`);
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
          const pp = body.pipeline_permissions as Record<string, Record<string, string | null>>;
          if (!pp || typeof pp !== 'object' || Array.isArray(pp)) throw new BadRequestException('Pipeline permissions are not valid');
          const known = new Set((await client.query(`SELECT id FROM pipelines`)).rows.map((x) => x.id as string));
          for (const [pipelineId, actions] of Object.entries(pp)) {
            if (!UUID.test(pipelineId) || !known.has(pipelineId)) throw new BadRequestException('Choose pipelines from the list');
            for (const [action, level] of Object.entries(actions ?? {})) {
              if (!(ACTIONS as readonly string[]).includes(action)) throw new BadRequestException(`Unknown action: ${action}`);
              if (level === null || level === 'inherit') {
                await client.query(`DELETE FROM crm_role_pipeline_permissions WHERE role_id = $1 AND pipeline_id = $2 AND action = $3`, [id, pipelineId, action]);
                continue;
              }
              if (typeof level !== 'string' || !(LEVELS as readonly string[]).includes(level)) throw new BadRequestException(`Unknown level: ${String(level)}`);
              if (YES_NO.includes(action as Action) && level !== 'none' && level !== 'all') throw new BadRequestException(`${action} is yes or no`);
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
          // just means "none" (the row is removed, and crm_item_levels already treats a missing row as none).
          const tp = body.type_permissions as Record<string, Record<string, string | null>>;
          if (!tp || typeof tp !== 'object' || Array.isArray(tp)) throw new BadRequestException('Record type permissions are not valid');
          const known = new Set((await client.query(`SELECT id FROM crm_record_types`)).rows.map((x) => x.id as string));
          for (const [typeId, actions] of Object.entries(tp)) {
            if (!UUID.test(typeId) || !known.has(typeId)) throw new BadRequestException('Choose record types from the list');
            for (const [action, level] of Object.entries(actions ?? {})) {
              if (!(ACTIONS as readonly string[]).includes(action)) throw new BadRequestException(`Unknown action: ${action}`);
              if (level === null || level === 'inherit') {
                await client.query(`DELETE FROM crm_role_type_permissions WHERE role_id = $1 AND record_type_id = $2 AND action = $3`, [id, typeId, action]);
                continue;
              }
              if (typeof level !== 'string' || !(LEVELS as readonly string[]).includes(level)) throw new BadRequestException(`Unknown level: ${String(level)}`);
              if (YES_NO.includes(action as Action) && level !== 'none' && level !== 'all') throw new BadRequestException(`${action} is yes or no`);
              await client.query(
                `INSERT INTO crm_role_type_permissions (role_id, tenant_id, record_type_id, action, level) VALUES ($1, $2, $3, $4, $5)
                 ON CONFLICT (role_id, record_type_id, action) DO UPDATE SET level = EXCLUDED.level`,
                [id, ctx.tenantId, typeId, action, level]
              );
            }
          }
          await client.query(`UPDATE crm_roles SET updated_at = now() WHERE id = $1`, [id]);
        }
        if (body?.rights !== undefined) {
          const r = body.rights as Record<string, unknown>;
          if (!r || typeof r !== 'object' || Array.isArray(r)) throw new BadRequestException('Rights are not valid');
          const clean: Record<string, boolean> = {};
          for (const [k, v] of Object.entries(r)) {
            if (!(k in RIGHTS)) throw new BadRequestException(`Unknown right: ${k}`);
            clean[k] = v === true;
          }
          await client.query(`UPDATE crm_roles SET rights = $2::jsonb, updated_at = now() WHERE id = $1`, [id, JSON.stringify(clean)]);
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
