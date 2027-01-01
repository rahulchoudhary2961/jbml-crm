import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service.js';
import { webAddress } from '../documents/public-link.js';
import { ReportMailer } from '../reports/mailer.js';
import { requireProject, UUID, type Ctx } from './task-access.js';

const INVITE_DAYS = 7;
/** Open invitations by email and phone that one project can have at a time. */
const MAX_OPEN = 200;
const html = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

function newToken() {
  const bytes = randomBytes(32);
  return { token: bytes.toString('hex'), hash: createHash('sha256').update(bytes).digest('hex') };
}

/** An email address, or a phone number as +<country><number>; ten digits are an Indian mobile. */
export function readContact(v: unknown): { method: 'email' | 'phone'; target: string } {
  const text = typeof v === 'string' ? v.trim() : '';
  if (text.includes('@')) {
    if (text.length > 320 || !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(text)) throw new BadRequestException('Enter a valid email address');
    return { method: 'email', target: text.toLowerCase() };
  }
  const digits = text.replace(/[\s().-]/g, '');
  if (/^(0|\+?91)?[6-9]\d{9}$/.test(digits)) return { method: 'phone', target: `+91${digits.slice(-10)}` };
  if (/^\+[1-9]\d{7,14}$/.test(digits)) return { method: 'phone', target: digits };
  throw new BadRequestException('Enter a phone number or an email address');
}

/** Inviting guests to a project (25990723, COL-10): by a link that can be refreshed, or one person by email or phone. */
@Injectable()
export class ProjectGuestsService {
  constructor(private db: DatabaseService, private mailer: ReportMailer) {}

  private async may(client: PoolClient, projectId: string) {
    await requireProject(client, projectId, 'invite', 'invite people to this project. Ask its owner or a moderator');
    const p = (await client.query(`SELECT id, name, archived_at FROM projects WHERE id = $1`, [projectId])).rows[0];
    if (p.archived_at) throw new BadRequestException('This project is archived');
    return p as { id: string; name: string };
  }

  /** The link, when there is one, and who has not answered yet. */
  async list(ctx: Ctx, projectId: string) {
    return this.db.transaction(async (client) => {
      await this.may(client, projectId);
      const rows = (await client.query(
        `SELECT id, method, target, token, invited_by, created_at, expires_at FROM project_guest_invites
          WHERE project_id = $1 AND revoked_at IS NULL AND accepted_at IS NULL AND (expires_at IS NULL OR expires_at > now()) ORDER BY created_at DESC`, [projectId])).rows;
      const link = rows.find((r) => r.method === 'link');
      return { link: link ? { token: link.token as string, invited_by: link.invited_by, created_at: link.created_at } : null, invitations: rows.filter((r) => r.method !== 'link').map(({ token: _t, ...r }) => r) };
    }, ctx);
  }

  /** The project's link. It is made the first time; `fresh` makes another, and the one before stops working. */
  async link(ctx: Ctx, projectId: string, fresh: boolean) {
    return this.db.transaction(async (client) => {
      await this.may(client, projectId);
      // Two people at once get the same link.
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`guest-link:${projectId}`]);
      const old = (await client.query(`SELECT id, token FROM project_guest_invites WHERE project_id = $1 AND method = 'link' AND revoked_at IS NULL`, [projectId])).rows[0];
      if (old && !fresh) return { token: old.token as string };
      if (old) await client.query(`UPDATE project_guest_invites SET revoked_at = now(), token = NULL WHERE id = $1`, [old.id]);
      const { token, hash } = newToken();
      await client.query(`INSERT INTO project_guest_invites (tenant_id, project_id, method, token_hash, token, invited_by) VALUES ($1, $2, 'link', $3, $4, $5)`, [ctx.tenantId, projectId, hash, token, ctx.userId]);
      await client.query(`SELECT project_guest_invited($1, 'link', $2)`, [projectId, !!old]);
      return { token };
    }, ctx);
  }

  /** Takes the link away without making another. */
  async closeLink(ctx: Ctx, projectId: string) {
    return this.db.transaction(async (client) => {
      await this.may(client, projectId);
      await client.query(`UPDATE project_guest_invites SET revoked_at = now(), token = NULL WHERE project_id = $1 AND method = 'link' AND revoked_at IS NULL`, [projectId]);
      return { closed: true };
    }, ctx);
  }

  /**
   * One person, by email or phone. The email goes out through the app's mailer. There is no SMS provider, so for a phone number the answer
   * carries the link and `sent` is false: whoever invites sends it on.
   */
  async invite(ctx: Ctx, projectId: string, body: { contact?: unknown }) {
    const { method, target } = readContact(body?.contact);
    const { token, hash } = newToken();
    const { project, from, company } = await this.db.transaction(async (client) => {
      const p = await this.may(client, projectId);
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`guest-invite:${projectId}`]);
      if (method === 'email') {
        const known = (await client.query(`SELECT id, role, status, EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = $2 AND m.user_id = p.id) AS inside FROM project_people() p WHERE lower(email) = $1`, [target, projectId])).rows[0];
        if (known?.inside) throw new BadRequestException('This person is in the project already');
        if (known && known.role !== 'guest') throw new BadRequestException(known.status === 'active' ? 'This is a colleague. Add them on the Employees tab.' : 'This person was deactivated. An admin can reactivate them on the Team page.');
      }
      await client.query(`UPDATE project_guest_invites SET revoked_at = now() WHERE project_id = $1 AND method = $2 AND target = $3 AND revoked_at IS NULL AND accepted_at IS NULL`, [projectId, method, target]);
      if ((await client.query(`SELECT count(*)::int AS n FROM project_guest_invites WHERE project_id = $1 AND method <> 'link' AND revoked_at IS NULL AND accepted_at IS NULL AND expires_at > now()`, [projectId])).rows[0].n >= MAX_OPEN) {
        throw new BadRequestException(`This project already has ${MAX_OPEN} open invitations. Cancel some, or use the link.`);
      }
      await client.query(
        `INSERT INTO project_guest_invites (tenant_id, project_id, method, target, token_hash, invited_by, expires_at) VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(days => $7))`,
        [ctx.tenantId, projectId, method, target, hash, ctx.userId, INVITE_DAYS]);
      await client.query(`SELECT project_guest_invited($1, $2, false)`, [projectId, method]);
      const who = (await client.query(`SELECT (SELECT COALESCE(full_name, email) FROM project_people() WHERE id = $1) AS me, (SELECT name FROM tenants WHERE id = $2) AS company`, [ctx.userId, ctx.tenantId])).rows[0];
      return { project: p.name, from: who.me as string, company: who.company as string };
    }, ctx);
    let sent = false;
    if (method === 'email') {
      const url = `${webAddress()}/join/guest?token=${token}`;
      try {
        await this.mailer.send({
          tenantId: ctx.tenantId, to: target, isPrivate: true, subject: `${from} invites you to the project ${project}`.replace(/[\r\n]+/g, ' ').slice(0, 200),
          html: `<p>${html(from)} of ${html(company)} invites you to the project “${html(project)}”. You can chat, work on tasks and join meetings there.</p><p><a href="${html(url)}">Accept the invitation</a></p><p>The link works once, for ${INVITE_DAYS} days.</p>`,
        });
        sent = true;
      } catch {
        // The invitation stands; the answer says it was not sent and carries the link.
      }
    }
    return { method, target, token, sent, expires_in_days: INVITE_DAYS };
  }

  async cancel(ctx: Ctx, projectId: string, inviteId: string) {
    return this.db.transaction(async (client) => {
      await this.may(client, projectId);
      const r = UUID.test(inviteId) ? await client.query(`UPDATE project_guest_invites SET revoked_at = now() WHERE id = $1 AND project_id = $2 AND method <> 'link' AND revoked_at IS NULL AND accepted_at IS NULL`, [inviteId, projectId]) : null;
      if (!r?.rowCount) throw new NotFoundException('That invitation is no longer open');
      return { cancelled: true };
    }, ctx);
  }
}
