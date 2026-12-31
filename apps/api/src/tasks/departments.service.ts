import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { requireAdmin } from '../common/admin.js';
import { DatabaseService } from '../database/database.service.js';
import { PeopleService } from './people.service.js';
import { cleanId, cleanIds, cleanInt, cleanText } from './task-fields.js';
import { requireTaskRight, type Ctx, type Q } from './task-access.js';

export const MAX_DEPARTMENT_ROWS = 500;
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const key = (name: string) => name.trim().toLowerCase();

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
    return this.db.transaction(async (client) => {
      await requireTaskRight(client, 'departments_edit', 'change departments');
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

  /**
   * Rows of a sheet as departments (ADM-07). A department is found by its name; a blank cell leaves what is there, people listed move in
   * and nobody is taken out. All of the sheet goes in or none of it: half a tree would leave departments in the wrong place.
   */
  async importRows(ctx: Ctx, body: { rows?: unknown }) {
    const rows = body?.rows;
    if (!Array.isArray(rows) || !rows.length) throw new BadRequestException('There are no rows to import');
    if (rows.length > MAX_DEPARTMENT_ROWS) throw new BadRequestException(`Import at most ${MAX_DEPARTMENT_ROWS} rows at a time`);
    return this.db.transaction(async (client) => {
      await requireTaskRight(client, 'departments_edit', 'change departments');
      await client.query(`SELECT id FROM departments FOR UPDATE`);
      const before = (await this.read(client)).departments as { id: string; name: string; parent_id: string | null; head_id: string | null; member_ids: string[] }[];
      const existing = new Map(before.map((d) => [key(d.name), d]));
      const everyone = (await this.people.listWith(client)).filter((p) => p.status === 'active');
      const errors: { row: number; message: string }[] = [];

      const inFile = new Map<string, number>();
      const read = (rows as Record<string, unknown>[]).map((r, i) => ({ row: i + 2, name: text(r?.name), under: text(r?.under), head: text(r?.head), people: text(r?.people) }));
      for (const r of read) {
        if (!r.name) errors.push({ row: r.row, message: 'Give the department a name' });
        else if (r.name.length > 100) errors.push({ row: r.row, message: 'The name can be 100 characters at most' });
        else if (inFile.has(key(r.name))) errors.push({ row: r.row, message: `“${r.name}” is also on row ${inFile.get(key(r.name))}` });
        else inFile.set(key(r.name), r.row);
      }

      const person = (row: number, what: string, name: string): string | null => {
        const byEmail = everyone.filter((p) => p.email.toLowerCase() === name.toLowerCase());
        const found = byEmail.length ? byEmail : everyone.filter((p) => p.name.trim().toLowerCase() === name.toLowerCase());
        if (found.length === 1) return found[0].id;
        errors.push({ row, message: found.length ? `${what}: ${found.length} people are called “${name}”. Use the email address` : `${what}: “${name}” was not found` });
        return null;
      };
      const placed = new Map<string, number>();
      const plan = read.map((r) => {
        const head = r.head ? person(r.row, 'Head', r.head) : null;
        const members = new Set<string>();
        for (const name of r.people.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean)) {
          const id = person(r.row, 'People', name);
          if (!id) continue;
          if (placed.has(id) && placed.get(id) !== r.row) errors.push({ row: r.row, message: `People: “${name}” is also in the department on row ${placed.get(id)}. A person is in one department` });
          else {
            placed.set(id, r.row);
            members.add(id);
          }
        }
        if (r.under && !inFile.has(key(r.under)) && !existing.has(key(r.under))) errors.push({ row: r.row, message: `Under: there is no department “${r.under}” here or in the file` });
        return { ...r, head, members: [...members] };
      });

      // The tree as it would be, by name: what is there, with the sheet laid over it. A chain that comes back to its start is a circle.
      const nameOf = new Map(before.map((d) => [d.id, key(d.name)]));
      const above = new Map(before.map((d) => [key(d.name), d.parent_id ? nameOf.get(d.parent_id)! : '']));
      for (const r of plan) if (r.name && (r.under || !above.has(key(r.name)))) above.set(key(r.name), key(r.under));
      for (const r of plan) {
        if (!r.name || !r.under) continue;
        const seen = new Set<string>();
        let at = key(r.under);
        while (at && at !== key(r.name) && !seen.has(at)) {
          seen.add(at);
          at = above.get(at) ?? '';
        }
        if (at === key(r.name)) errors.push({ row: r.row, message: `“${r.name}” cannot be under “${r.under}”: that would put it under itself` });
      }
      if (errors.length) return { created: 0, updated: 0, errors: errors.sort((a, b) => a.row - b.row), departments: before };

      // Every department exists before any is put under another, so the order of the rows does not matter.
      const ids = new Map(before.map((d) => [key(d.name), d.id]));
      let created = 0;
      let updated = 0;
      try {
        for (const r of plan) {
          if (ids.has(key(r.name))) continue;
          const made = await client.query(`INSERT INTO departments (tenant_id, name) VALUES ($1, $2) RETURNING id`, [ctx.tenantId, r.name]);
          ids.set(key(r.name), made.rows[0].id);
          created++;
        }
      } catch (err) {
        if ((err as { code?: string }).code === '23505') throw new ConflictException('A department was added while you were importing. Please try again.');
        throw err;
      }
      for (const r of plan) {
        const id = ids.get(key(r.name))!;
        const cur = existing.get(key(r.name));
        const parent = r.under ? ids.get(key(r.under))! : (cur?.parent_id ?? null);
        const head = r.head ?? cur?.head_id ?? null;
        const joining = r.members.filter((u) => !cur?.member_ids.includes(u));
        if (cur && (parent !== cur.parent_id || head !== cur.head_id || joining.length)) updated++;
        await client.query(`UPDATE departments SET parent_id = $2, head_id = $3 WHERE id = $1`, [id, parent, head]);
        if (joining.length) {
          await client.query(`DELETE FROM department_members WHERE user_id = ANY($1::uuid[])`, [joining]);
          await client.query(`INSERT INTO department_members (tenant_id, department_id, user_id) SELECT $1, $2, u FROM unnest($3::uuid[]) u`, [ctx.tenantId, id, joining]);
        }
      }
      return { created, updated, errors, ...(await this.read(client)) };
    }, ctx);
  }

  /** The departments under it move up to its parent; its people are left without one. */
  async remove(ctx: Ctx, id: string) {
    return this.db.transaction(async (client) => {
      await requireTaskRight(client, 'departments_edit', 'change departments');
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
