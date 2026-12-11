import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { createHash } from 'crypto';
import { DatabaseService } from '../database/database.service.js';
import { pgToHttp } from '../common/db-helpers.js';
import { AuthService } from './auth.service.js';

/** Invite links (ADM-01): look up and accept, before the person is signed in. */
@Injectable()
export class InvitesService {
  constructor(
    private db: DatabaseService,
    private auth: AuthService
  ) {}

  static hash(token: string): string {
    if (!/^[0-9a-f]{64}$/i.test(token ?? '')) throw new NotFoundException('This invite link is not valid');
    return createHash('sha256').update(token, 'hex').digest('hex');
  }

  async lookup(token: string) {
    const result = await this.db.queryNoContext(
      'SELECT email, company, invited_by, role, user_exists, status FROM invite_lookup($1)',
      [InvitesService.hash(token)]
    );
    if (result.rows.length === 0) throw new NotFoundException('This invite link is not valid');
    return result.rows[0];
  }

  async accept(token: string, body: { password?: string; fullName?: string }) {
    const tokenHash = InvitesService.hash(token);
    const invite = await this.lookup(token);
    if (invite.status !== 'open') {
      const why = invite.status === 'expired' ? 'has expired' : 'was already used or cancelled';
      throw new BadRequestException(`This invite link ${why}. Ask for a new one.`);
    }

    let existingUserId: string | null = null;
    let passwordHash: string | null = null;
    if (invite.user_exists) {
      // Joining with an existing account: prove it with that account's password.
      const user = await this.auth.verifyPassword(invite.email, body.password ?? '');
      existingUserId = user.id;
    } else {
      if (!body.fullName?.trim()) throw new BadRequestException('Enter your name');
      passwordHash = await bcrypt.hash(AuthService.checkPassword(body.password), 10);
    }

    const { token: session, tokenHash: sessionHash, expiresAt } = this.auth.newSession();
    try {
      const result = await this.db.queryNoContext(
        'SELECT out_user_id, out_tenant_id FROM invite_accept($1, $2, $3, $4, $5, $6)',
        [tokenHash, existingUserId, passwordHash, body.fullName?.trim() || null, sessionHash, expiresAt]
      );
      const { out_user_id: id, out_tenant_id: tenantId } = result.rows[0];
      return { id, email: invite.email, token: session, tenantId, companies: await this.auth.getUserCompanies(id) };
    } catch (err) {
      throw pgToHttp(err);
    }
  }
}
