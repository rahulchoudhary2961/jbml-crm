import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service.js';
import { requireTaskRight, taskRight, TASK_RIGHT_GROUPS, TASK_RIGHTS, UUID, type Ctx } from './task-access.js';
import { cleanText } from './task-fields.js';

const MAX_ROLES = 100;
const MAX_MEMBERS = 500;
const MEMBER_KEYS = { user: 'user_id', department: 'department_id', project: 'project_id', group: 'group_key' } as const;
type MemberType = keyof typeof MEMBER_KEYS;
export const TASK_GROUPS = { supervisors: 'Supervisors (heads of departments)', everyone: 'All employees' } as const;

/** Access permissions for tasks (TSK-14): roles of their own, given to people, departments, projects and predefined groups. */
@Injectable()
export class TaskRolesService {
  constructor(private db: DatabaseService) {}

  private managed<T>(ctx: Ctx, fn: (client: PoolClient) => Promise<T>) {
    return this.db.transaction(async (client) => {
      await requireTaskRight(client, 'task_access', 'manage the access permissions of tasks');
      return fn(client);
    }, ctx);
  }

  /** Every role with its rights and who has it, and what can be chosen. */
  private async all(client: PoolClient) {
    const roles = (await client.query(`SELECT id, name, system_key, rights FROM task_roles ORDER BY array_position(ARRAY['full', 'supervisor', 'employee'], system_key), lower(name)`)).rows;
    const members = (await client.query(
      `SELECT m.id, m.role_id, m.user_id, m.department_id, m.project_id, m.group_key, d.name AS department_name, p.name AS project_name
         FROM task_role_members m LEFT JOIN departments d ON d.id = m.department_id LEFT JOIN projects p ON p.id = m.project_id ORDER BY m.id`)).rows;
    const departments = (await client.query(`SELECT id, name FROM departments ORDER BY lower(name)`)).rows;
    const projects = (await client.query(`SELECT id, name FROM projects WHERE archived_at IS NULL ORDER BY lower(name)`)).rows;
    return {
      roles: roles.map((r) => ({
        ...r,
        members: members.filter((m) => m.role_id === r.id).map((m) => {
          const type = (Object.keys(MEMBER_KEYS) as MemberType[]).find((t) => m[MEMBER_KEYS[t]])!;
          // A private project the person is not in has no name for them.
          const name = { user: null, department: m.department_name, project: m.project_name ?? 'A private project', group: TASK_GROUPS[m.group_key as keyof typeof TASK_GROUPS] }[type];
          return { type, id: m[MEMBER_KEYS[type]] as string, name };
        }),
      })),
      groups: TASK_RIGHT_GROUPS,
      predefined: Object.entries(TASK_GROUPS).map(([id, name]) => ({ id, name })),
      departments, projects,
    };
  }

  list(ctx: Ctx) {
    return this.managed(ctx, (client) => this.all(client));
  }

  private cleanRights(raw: unknown): Record<string, boolean> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new BadRequestException('Rights are not valid');
    const out: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (!(k in TASK_RIGHTS)) throw new BadRequestException(`Unknown right: ${k}`);
      if (typeof v !== 'boolean') throw new BadRequestException(`${k} must be true or false`);
      out[k] = v;
    }
    return out;
  }
  private async name(client: PoolClient, raw: unknown, self: string | null) {
    const name = cleanText(raw, 'The name', 100);
    if (!name) throw new BadRequestException('Give the role a name');
    if ((await client.query(`SELECT 1 FROM task_roles WHERE lower(name) = lower($1) AND id IS DISTINCT FROM $2`, [name, self])).rows.length) throw new BadRequestException('There is already a role with that name');
    return name;
  }
  private async role(client: PoolClient, id: string) {
    const r = UUID.test(id) ? (await client.query(`SELECT * FROM task_roles WHERE id = $1 FOR UPDATE`, [id])).rows[0] : null;
    if (!r) throw new NotFoundException('Role not found');
    return r;
  }

  private async setMembers(client: PoolClient, ctx: Ctx, roleId: string, raw: unknown) {
    if (!Array.isArray(raw) || raw.length > MAX_MEMBERS) throw new BadRequestException('Members are not valid');
    const seen = new Map<string, { type: MemberType; id: string }>();
    for (const m of raw as { type?: string; id?: string }[]) {
      const type = m?.type as MemberType;
      if (!(type in MEMBER_KEYS) || typeof m.id !== 'string' || (type === 'group' ? !(m.id in TASK_GROUPS) : !UUID.test(m.id))) throw new BadRequestException('Members are not valid');
      seen.set(`${type}:${m.id}`, { type, id: m.id });
    }
    const had = new Set((await client.query(`SELECT * FROM task_role_members WHERE role_id = $1`, [roleId])).rows.map((m) => (Object.keys(MEMBER_KEYS) as MemberType[]).map((t) => m[MEMBER_KEYS[t]] && `${t}:${m[MEMBER_KEYS[t]]}`).find(Boolean) as string));
    const TABLE = { user: `SELECT 1 FROM tenant_members() WHERE id = $1`, department: `SELECT 1 FROM departments WHERE id = $1`, project: `SELECT 1 FROM projects WHERE id = $1` };
    for (const [key, m] of seen) {
      if (had.has(key)) continue;
      if (m.type !== 'group' && !(await client.query(TABLE[m.type], [m.id])).rows.length) throw new BadRequestException(`That ${m.type === 'user' ? 'person' : m.type} does not exist`);
      await client.query(`INSERT INTO task_role_members (tenant_id, role_id, ${MEMBER_KEYS[m.type]}) VALUES ($1, $2, $3)`, [ctx.tenantId, roleId, m.id]);
    }
    for (const key of had) {
      if (seen.has(key)) continue;
      const [type, id] = key.split(':') as [MemberType, string];
      await client.query(`DELETE FROM task_role_members WHERE role_id = $1 AND ${MEMBER_KEYS[type]} = $2`, [roleId, id]);
    }
  }

  /** A new role, empty or with the rights of another one. Its members are not copied. */
  create(ctx: Ctx, body: { name?: unknown; copy_of?: string; rights?: unknown; members?: unknown }) {
    return this.managed(ctx, async (client) => {
      if ((await client.query(`SELECT count(*)::int AS n FROM task_roles`)).rows[0].n >= MAX_ROLES) throw new BadRequestException(`A company can have at most ${MAX_ROLES} task roles`);
      const from = body?.copy_of ? await this.role(client, body.copy_of) : null;
      const name = await this.name(client, body?.name, null);
      const base = from?.system_key === 'full' ? Object.fromEntries(Object.keys(TASK_RIGHTS).map((k) => [k, true])) : (from?.rights ?? {});
      const rights = { ...base, ...(body?.rights === undefined ? {} : this.cleanRights(body.rights)) };
      const id = (await client.query(`INSERT INTO task_roles (tenant_id, name, rights) VALUES ($1, $2, $3) RETURNING id`, [ctx.tenantId, name, JSON.stringify(rights)])).rows[0].id as string;
      if (body?.members !== undefined) await this.setMembers(client, ctx, id, body.members);
      return { id, ...(await this.all(client)) };
    });
  }

  update(ctx: Ctx, id: string, body: { name?: unknown; rights?: unknown; members?: unknown }) {
    return this.managed(ctx, async (client) => {
      const r = await this.role(client, id);
      if (body?.name !== undefined) await client.query(`UPDATE task_roles SET name = $2 WHERE id = $1`, [id, await this.name(client, body.name, id)]);
      if (body?.rights !== undefined) {
        if (r.system_key === 'full') throw new BadRequestException('Full access always allows everything. Copy it to make a role with less.');
        await client.query(`UPDATE task_roles SET rights = rights || $2::jsonb WHERE id = $1`, [id, JSON.stringify(this.cleanRights(body.rights))]);
      }
      if (body?.members !== undefined) {
        if (r.system_key === 'employee') throw new BadRequestException('Every employee has this role already');
        await this.setMembers(client, ctx, id, body.members);
      }
      // Whoever takes the right away from themselves is told "saved", not "no permission".
      return (await taskRight(client, 'task_access')) ? this.all(client) : { out_of_reach: true };
    });
  }

  remove(ctx: Ctx, id: string) {
    return this.managed(ctx, async (client) => {
      const r = await this.role(client, id);
      if (r.system_key) throw new BadRequestException('The standard roles stay. Switch their permissions off instead.');
      await client.query(`DELETE FROM task_roles WHERE id = $1`, [id]);
      return (await taskRight(client, 'task_access')) ? this.all(client) : { out_of_reach: true };
    });
  }
}
