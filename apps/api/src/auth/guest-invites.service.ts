import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { DatabaseService } from '../database/database.service.js';
import { pgToHttp } from '../common/db-helpers.js';
import { AuthService } from './auth.service.js';
import { InvitesService } from './invites.service.js';

const WHY: Record<string, string> = { expired: 'This invitation has expired. Ask for a new one.', accepted: 'This invitation was already used. Sign in instead, or ask for a new one.', revoked: 'This link no longer works. Ask for a new one.', archived: 'This project is archived. Ask the person who invited you.' };

/** A guest's side of an invitation to a project (COL-10), before they are signed in. */
@Injectable()
export class GuestInvitesService {
  constructor(private db: DatabaseService, private auth: AuthService) {}

  async lookup(token: string) {
    const r = await this.db.queryNoContext('SELECT method, email, company, project, invited_by, user_exists, status FROM guest_invite_lookup($1)', [InvitesService.hash(token)]);
    if (!r.rows.length) throw new NotFoundException('This invitation is not valid');
    return r.rows[0];
  }

  /** Someone who has an account proves it with its password, whoever they are: an employee of the company stays one. */
  async accept(token: string, body: { email?: string; password?: string; fullName?: string; has_account?: boolean }) {
    const invite = await this.lookup(token);
    if (invite.status !== 'open') throw new BadRequestException(WHY[invite.status] ?? WHY.revoked);
    const email = String(invite.email ?? body.email ?? '').trim().toLowerCase();
    if (email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('Enter a valid email address');
    let existing: string | null = null;
    let passwordHash: string | null = null;
    if (invite.user_exists || body.has_account) existing = (await this.auth.verifyPassword(email, body.password ?? '')).id;
    else {
      const name = typeof body.fullName === 'string' ? body.fullName.trim() : '';
      if (!name) throw new BadRequestException('Enter your name');
      if (name.length > 120) throw new BadRequestException('Name is too long');
      passwordHash = await bcrypt.hash(AuthService.checkPassword(body.password), 10);
    }
    const { token: session, tokenHash, expiresAt } = this.auth.newSession();
    try {
      const r = (await this.db.queryNoContext('SELECT out_user_id, out_tenant_id, out_project_id FROM guest_invite_accept($1, $2, $3, $4, $5, $6, $7)',
        [InvitesService.hash(token), existing, email, passwordHash, typeof body.fullName === 'string' ? body.fullName.trim() : null, tokenHash, expiresAt])).rows[0];
      return { id: r.out_user_id, email, token: session, tenantId: r.out_tenant_id, project_id: r.out_project_id, companies: await this.auth.getUserCompanies(r.out_user_id) };
    } catch (err) {
      if ((err as { code?: string })?.code === '23505') throw new BadRequestException('You already have an account. Enter its password to join.');
      throw pgToHttp(err);
    }
  }
}
