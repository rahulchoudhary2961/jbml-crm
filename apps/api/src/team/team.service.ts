import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { DatabaseService } from '../database/database.service.js';
import { showDeleted } from '../common/recycle.js';
import { companyWide } from '../common/access.js';
import { pgToHttp } from '../common/db-helpers.js';
import { AuthService } from '../auth/auth.service.js';
import { initialsOf, nameFromEmail } from '../tasks/people.service.js';
import { GST_STATES, cleanPan, cleanStateCode, parseGstin } from '../common/gst.js';

type Ctx = { tenantId: string; userId: string };
const INVITE_DAYS = 7;
/** A UPI ID looks like name@bank. */
function cleanUpi(v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null;
  const u = typeof v === 'string' ? v.trim() : '';
  if (!/^[a-zA-Z0-9._-]{2,256}@[a-zA-Z]{2,64}$/.test(u)) throw new BadRequestException('UPI ID should look like sharmatextiles@okhdfcbank');
  return u;
}

const PLAN_LABEL: Record<string, string> = {
  free: 'Free',
  start: 'Start',
  standard: 'Standard',
  professional: 'Professional',
  enterprise: 'Enterprise',
};

/** Team, invites and seats for the current company (ADM-01, ADM-03, ADM-04). */
@Injectable()
export class TeamService {
  constructor(
    private db: DatabaseService,
    private auth: AuthService
  ) {}

  private async myRole(ctx: Ctx): Promise<string> {
    const r = await this.db.query('SELECT role FROM tenant_members() WHERE id = $1', [ctx.userId], ctx);
    return r.rows[0]?.role ?? 'member';
  }

  private async requireAdmin(ctx: Ctx) {
    const role = await this.myRole(ctx);
    if (role !== 'owner' && role !== 'admin') {
      throw new ForbiddenException('Only the owner or an admin can manage the team');
    }
    return role;
  }

  async seats(ctx: Ctx) {
    const r = await this.db.query('SELECT * FROM tenant_seats()', [], ctx);
    const s = r.rows[0];
    return { ...s, free: Math.max(s.seat_limit - s.used - s.pending, 0) };
  }

  async me(ctx: Ctx) {
    const [profile, company, companies, role, seats] = await Promise.all([
      this.db.queryNoContext('SELECT id, email, full_name FROM auth_user_profile($1)', [ctx.userId]),
      this.db.query('SELECT id, name, plan FROM tenants WHERE id = $1', [ctx.tenantId], ctx),
      this.auth.getUserCompanies(ctx.userId),
      this.myRole(ctx),
      this.seats(ctx),
    ]);
    const p = profile.rows[0];
    const name = p.full_name || nameFromEmail(p.email);
    const c = company.rows[0];
    return {
      user: { id: p.id, email: p.email, name, initials: initialsOf(name), has_name: !!p.full_name },
      company: { id: c.id, name: c.name, plan: c.plan, plan_label: PLAN_LABEL[c.plan] ?? c.plan },
      role,
      companies,
      seats,
    };
  }

  /** Company profile used on quotes and invoices (SET-01). */
  async companyProfile(ctx: Ctx) {
    const r = await this.db.query(
      `SELECT id, name, gstin, state, address, phone, email, pan, bank_details, invoice_terms, upi_id, website, plan, seat_limit
       FROM tenants WHERE id = $1`,
      [ctx.tenantId],
      ctx
    );
    const c = r.rows[0];
    return { ...c, state_name: c.state ? GST_STATES[c.state] ?? null : null, states: GST_STATES };
  }

  async updateCompanyProfile(ctx: Ctx, body: Record<string, unknown>) {
    const b = body ?? {};
    const { gstin, state: fromGstin } = parseGstin(b.gstin);
    const state = fromGstin ?? cleanStateCode(b.state);
    const email = typeof b.email === 'string' ? b.email.trim() : '';
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('Enter a valid email');
    const text = (k: string) => (typeof b[k] === 'string' ? (b[k] as string).trim() : '') || null;
    const website = text('website');
    if (website && (website.length > 200 || !/^(https?:\/\/)?[^\s\/.]+(\.[^\s\/.]+)+(\/\S*)?$/i.test(website))) throw new BadRequestException('Enter a website like www.example.in');
    try {
      await this.db.query(
        'SELECT company_update_profile($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)',
        [text('name'), gstin, state, text('address'), text('phone'), email || null, gstin ? gstin.slice(2, 12) : cleanPan(b.pan), text('bank_details'), text('invoice_terms'), cleanUpi(b.upi_id)],
        ctx
      );
      // Left out of the request, the website stays as it is.
      if (b.website !== undefined) await this.db.query('SELECT company_set_website($1)', [website], ctx);
    } catch (err) {
      throw pgToHttp(err);
    }
    return this.companyProfile(ctx);
  }

  async setMyName(ctx: Ctx, fullName: unknown) {
    if (typeof fullName !== 'string' || !fullName.trim()) throw new BadRequestException('Enter your name');
    if (fullName.trim().length > 120) throw new BadRequestException('Name is too long');
    await this.db.queryNoContext('SELECT auth_set_name($1, $2)', [ctx.userId, fullName.trim()]);
    return this.me(ctx);
  }

  async list(ctx: Ctx) {
    const role = await this.myRole(ctx);
    const members = await this.db.query(
      'SELECT id, email, role, full_name, status, joined_at FROM tenant_members()',
      [],
      ctx
    );
    const isAdmin = role === 'owner' || role === 'admin';
    const invites = isAdmin
      ? await this.db.query(
          `SELECT id, email, role, created_at, expires_at, invited_by
           FROM invites WHERE accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()
           ORDER BY created_at DESC`,
          [],
          ctx
        )
      : { rows: [] };
    return {
      my_role: role,
      members: members.rows.map((m) => {
        const name = m.full_name || nameFromEmail(m.email);
        return { ...m, name, initials: initialsOf(name) };
      }),
      invites: invites.rows,
      seats: await this.seats(ctx),
    };
  }

  /** Creates an invite and returns its one-time link token (shown once; only a hash is stored). */
  async invite(ctx: Ctx, body: { email?: string; role?: string }) {
    await this.requireAdmin(ctx);
    const email = String(body?.email ?? '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('Enter a valid email address');
    const role = body?.role ?? 'member';
    if (!['admin', 'member'].includes(role)) throw new BadRequestException('Role must be admin or member');

    const existing = await this.db.query(
      `SELECT status FROM tenant_members() WHERE lower(email) = $1`,
      [email],
      ctx
    );
    if (existing.rows[0]?.status === 'active') throw new BadRequestException('This person is already in the team');
    if (existing.rows[0]?.status === 'deactivated') {
      throw new BadRequestException('This person was deactivated. Reactivate them from the team list instead.');
    }

    const seats = await this.seats(ctx);
    if (seats.free <= 0) {
      throw pgToHttp({
        code: '53400',
        where: 'PL/pgSQL',
        message: `All ${seats.seat_limit} seats are in use. Add seats or upgrade the plan to invite more people.`,
      });
    }
    if (role === 'admin' && seats.admins >= seats.admin_limit) {
      throw pgToHttp({
        code: '53400',
        where: 'PL/pgSQL',
        message: `Your plan allows ${seats.admin_limit} admin(s). Invite them as a member, or upgrade the plan.`,
      });
    }

    const tokenBytes = randomBytes(32);
    const token = tokenBytes.toString('hex');
    const tokenHash = createHash('sha256').update(tokenBytes).digest('hex');
    const expiresAt = new Date(Date.now() + INVITE_DAYS * 24 * 3600 * 1000);
    const result = await this.db.query(
      `INSERT INTO invites (tenant_id, email, role, token_hash, invited_by, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (tenant_id, lower(email)) WHERE accepted_at IS NULL AND revoked_at IS NULL
       DO UPDATE SET token_hash = EXCLUDED.token_hash, role = EXCLUDED.role,
                     invited_by = EXCLUDED.invited_by, expires_at = EXCLUDED.expires_at, created_at = now()
       RETURNING id, email, role, created_at, expires_at`,
      [ctx.tenantId, email, role, tokenHash, ctx.userId, expiresAt],
      ctx
    );
    return { invite: result.rows[0], token };
  }

  async revokeInvite(ctx: Ctx, inviteId: string) {
    await this.requireAdmin(ctx);
    const result = await this.db.query(
      `UPDATE invites SET revoked_at = now() WHERE id = $1 AND accepted_at IS NULL AND revoked_at IS NULL RETURNING id`,
      [inviteId],
      ctx
    );
    if (result.rows.length === 0) throw new NotFoundException('Invite not found');
    return { revoked: true };
  }

  /**
   * Change someone's role or status. When deactivating, their open work can be
   * handed to someone else (ADM-01: "hand a leaver's records to someone else").
   */
  async updateMember(ctx: Ctx, userId: string, body: { role?: string; status?: string; reassign_to?: string }) {
    const role = body?.role ?? null;
    const status = body?.status ?? null;
    if (status && !['active', 'deactivated'].includes(status)) {
      throw new BadRequestException('Status must be active or deactivated');
    }
    return this.db
      .transaction(async (client) => {
        await client.query('SELECT team_update_member($1, $2, $3)', [userId, role, status]);
        // A leaver's work is handed over, including leads in the recycle bin.
        await showDeleted(client);
        await companyWide(client);
        if (status === 'deactivated' && body.reassign_to) {
          const to = await client.query(
            `SELECT 1 FROM tenant_members() WHERE id = $1 AND status = 'active'`,
            [body.reassign_to]
          );
          if (to.rows.length === 0) throw new BadRequestException('Hand the work to someone active in the team');
          await client.query(
            `UPDATE tasks SET responsible_id = $2, updated_at = now() WHERE responsible_id = $1 AND status <> 'done'`,
            [userId, body.reassign_to]
          );
          await client.query(`UPDATE leads SET owner_id = $2, updated_at = now() WHERE owner_id = $1`, [userId, body.reassign_to]);
          // Open calls, meetings and to-dos (CRM-31), including ones on records the leaver did not own.
          await client.query(`UPDATE crm_activities SET responsible_id = $2, updated_at = now() WHERE responsible_id = $1 AND completed_at IS NULL`, [userId, body.reassign_to]);
          await client.query(
            `UPDATE deals SET owner_id = $2, updated_at = now() WHERE owner_id = $1 AND status = 'open'`,
            [userId, body.reassign_to]
          );
        }
        return { updated: true };
      }, ctx)
      .catch((err) => {
        throw pgToHttp(err);
      });
  }
}
