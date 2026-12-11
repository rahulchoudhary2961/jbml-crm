import { BadRequestException, Injectable } from '@nestjs/common';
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
   * Everyone on a task in a private project must be able to see that project
   * (its creator or a member); otherwise they'd be given a task they cannot open.
   */
  async assertProjectAccess(client: PoolClient, projectId: string | null, ids: (string | null | undefined)[]) {
    const wanted = [...new Set(ids.filter((id): id is string => !!id))];
    if (!projectId || wanted.length === 0) return;
    const result = await client.query(
      `SELECT u.id FROM unnest($2::uuid[]) AS u(id)
       JOIN projects p ON p.id = $1 AND p.is_private
       WHERE u.id <> p.created_by
         AND NOT EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = p.id AND m.user_id = u.id)`,
      [projectId, wanted]
    );
    if (result.rows.length > 0) {
      throw new BadRequestException(
        'This is a private project. Add these people to the project before giving them the task.'
      );
    }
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
