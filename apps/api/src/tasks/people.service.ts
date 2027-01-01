import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service.js';

export interface Person {
  id: string;
  email: string;
  role: string;
  name: string;
  initials: string;
  status: string;
}

/** "priya.sharma@acme.in" -> "Priya Sharma". Users have no name column until invites (ADM-01) land. */
export function nameFromEmail(email: string): string {
  const local = email.split('@')[0] ?? email;
  // Drop number-only parts ("priya.sharma.1987" -> "Priya Sharma").
  const words = local.split(/[._\-+]+/).filter((w) => w && !/^\d+$/.test(w));
  if (words.length === 0) return email;
  return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
}

export function initialsOf(name: string): string {
  const parts = name.split(' ').filter(Boolean);
  const letters = parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : name.slice(0, 2);
  return letters.toUpperCase();
}

/** People in the current company, read through the tenant_members() SECURITY DEFINER function. */
@Injectable()
export class PeopleService {
  constructor(private db: DatabaseService) {}

  private toPerson(row: { id: string; email: string; role: string; full_name: string | null; status: string }): Person {
    const name = row.full_name || nameFromEmail(row.email);
    return { id: row.id, email: row.email, role: row.role, name, initials: initialsOf(name), status: row.status };
  }

  async list(tenantId: string, userId: string): Promise<Person[]> {
    const result = await this.db.query('SELECT id, email, role, full_name, status FROM tenant_members()', [], {
      tenantId,
      userId,
    });
    return result.rows.map((r) => this.toPerson(r));
  }

  async listWith(client: PoolClient): Promise<Person[]> {
    const result = await client.query('SELECT id, email, role, full_name, status FROM tenant_members()');
    return result.rows.map((r) => this.toPerson(r));
  }

  /**
   * Who may be given work (TSK-14): by the rights for the person's own department and for others; fellow members of the project always.
   * Someone outside a private project sees the task they are given and nothing else of it.
   */
  async assertMayAssign(client: PoolClient, projectId: string | null, ids: (string | null | undefined)[]) {
    const wanted = [...new Set(ids.filter((id): id is string => !!id))];
    if (!wanted.length) return;
    const no = (await client.query(`SELECT COALESCE(m.full_name, m.email) AS name FROM tenant_members() m WHERE m.id = ANY($1::uuid[]) AND NOT task_can_assign(m.id, $2) ORDER BY 1`, [wanted, projectId])).rows;
    if (no.length) throw new ForbiddenException(`You do not have permission to assign tasks to ${no.map((r) => r.name).join(', ')}`);
  }

  /** Throws 400 unless every id belongs to someone in the current company. */
  async assertMembers(client: PoolClient, ids: (string | null | undefined)[]): Promise<void> {
    const wanted = [...new Set(ids.filter((id): id is string => !!id))];
    if (wanted.length === 0) return;
    const result = await client.query(
      "SELECT id FROM tenant_members() WHERE id = ANY($1::uuid[]) AND status = 'active'",
      [wanted]
    );
    if (result.rows.length !== wanted.length) {
      throw new BadRequestException('Everyone on a task must be an active member of this company');
    }
  }
}
