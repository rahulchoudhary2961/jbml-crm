import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { requireAdmin } from '../common/admin.js';
import { DatabaseService } from '../database/database.service.js';
import { PeopleService } from './people.service.js';
import { cleanId, cleanIds, cleanInt, cleanText } from './task-fields.js';
import type { Ctx, Q } from './task-access.js';

/** Departments in their small form (ADM-07: name, parent, head, members), and the company-wide task settings (TSK-08, TSK-13). */
@Injectable()
export class DepartmentsService {
  constructor(private db: DatabaseService, private people: PeopleService) {}

  private read = async (client: Q) => ({
    departments: (await client.query(
      `SELECT d.id, d.name, d.parent_id, d.head_id, ARRAY(SELECT m.user_id FROM department_members m WHERE m.department_id = d.id) AS member_ids FROM departments d ORDER BY lower(d.name)`
    )).rows,
  });

  async list(ctx: Ctx) {
    return this.db.transaction((client) => this.read(client), ctx);
  }

  async save(ctx: Ctx, id: string | null, body: { name?: unknown; parent_id?: unknown; head_id?: unknown; member_ids?: unknown }) {
    await requireAdmin(this.db, ctx, 'change departments');
    return this.db.transaction(async (client) => {
      const cur = id ? (await client.query(`SELECT * FROM departments WHERE id = $1 FOR UPDATE`, [cleanId(id, 'Department')])).rows[0] : null;
      if (id && !cur) throw new NotFoundException('Department not found');
      const name = body?.name !== undefined || !cur ? cleanText(body?.name, 'The name', 100) : cur.name;
      if (!name) throw new BadRequestException('Give the department a name');
      const parent = body?.parent_id !== undefined ? cleanId(body.parent_id, 'parent_id') : (cur?.parent_id ?? null);
      const head = body?.head_id !== undefined ? cleanId(body.head_id, 'head_id') : (cur?.head_id ?? null);
      const members = body?.member_ids !== undefined ? cleanIds(body.member_ids, 'member_ids') : null;
      await this.people.assertMembers(client, [head === cur?.head_id ? null : head, ...(members ?? [])]);
      if (parent) {
        const up = await client.query(`WITH RECURSIVE up AS (SELECT id, parent_id, 1 AS n FROM departments WHERE id = $1 UNION ALL SELECT d.id, d.parent_id, up.n + 1 FROM up JOIN departments d ON d.id = up.parent_id WHERE up.n < 50) SELECT id FROM up`, [parent]);
        if (!up.rows.length) throw new BadRequestException('That parent department does not exist');
        if (up.rows.some((r) => r.id === id)) throw new BadRequestException('A department cannot be under itself');
      }
      try {
        const saved = cur
          ? await client.query(`UPDATE departments SET name = $2, parent_id = $3, head_id = $4 WHERE id = $1 RETURNING id`, [id, name, parent, head])
          : await client.query(`INSERT INTO departments (tenant_id, name, parent_id, head_id) VALUES ($1, $2, $3, $4) RETURNING id`, [ctx.tenantId, name, parent, head]);
        id = saved.rows[0].id as string;
      } catch (err) {
        if ((err as { code?: string }).code === '23505') throw new ConflictException(`There is already a department called “${name}”`);
        throw err;
      }
      if (members) {
        // A person is in one department: joining this one leaves the other.
        await client.query(`DELETE FROM department_members WHERE department_id = $1 OR user_id = ANY($2::uuid[])`, [id, members]);
        await client.query(`INSERT INTO department_members (tenant_id, department_id, user_id) SELECT $1, $2, u FROM unnest($3::uuid[]) u`, [ctx.tenantId, id, members]);
      }
      return this.read(client);
    }, ctx);
  }

  /** The departments under it move up to its parent; its people are left without one. */
  async remove(ctx: Ctx, id: string) {
    await requireAdmin(this.db, ctx, 'change departments');
    return this.db.transaction(async (client) => {
      const cur = (await client.query(`SELECT parent_id FROM departments WHERE id = $1 FOR UPDATE`, [cleanId(id, 'Department')])).rows[0];
      if (!cur) throw new NotFoundException('Department not found');
      await client.query(`UPDATE departments SET parent_id = $2 WHERE parent_id = $1`, [id, cur.parent_id]);
      await client.query(`DELETE FROM departments WHERE id = $1`, [id]);
      return this.read(client);
    }, ctx);
  }

  async settings(ctx: Ctx) {
    const s = (await this.db.query(`SELECT default_deadline_days, escalate_after_hours FROM task_settings`, [], ctx)).rows[0];
    return s ?? { default_deadline_days: 5, escalate_after_hours: 24 };
  }

  async saveSettings(ctx: Ctx, body: { default_deadline_days?: unknown; escalate_after_hours?: unknown }) {
    await requireAdmin(this.db, ctx, 'change the task settings');
    const cur = await this.settings(ctx);
    const days = body?.default_deadline_days !== undefined ? cleanInt(body.default_deadline_days, 'Working days', 1, 365) : cur.default_deadline_days;
    const hours = body?.escalate_after_hours !== undefined ? cleanInt(body.escalate_after_hours, 'Hours', 1, 720) : cur.escalate_after_hours;
    await this.db.query(
      `INSERT INTO task_settings (tenant_id, default_deadline_days, escalate_after_hours) VALUES ($1, $2, $3) ON CONFLICT (tenant_id) DO UPDATE SET default_deadline_days = $2, escalate_after_hours = $3, updated_at = now()`,
      [ctx.tenantId, days, hours], ctx
    );
    return this.settings(ctx);
  }
}
