import { Injectable, BadRequestException, UnauthorizedException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import bcrypt from 'bcryptjs';
import { createHash, randomBytes } from 'crypto';

@Injectable()
export class AuthService {
  constructor(private db: DatabaseService) {}

  /** Password rule shown on the sign-up and join pages (ADM-08 basics). */
  static checkPassword(password: unknown): string {
    if (typeof password !== 'string' || password.length < 8) {
      throw new BadRequestException('Password must be at least 8 characters');
    }
    if (password.length > 200) throw new BadRequestException('Password is too long');
    return password;
  }

  async signUp(email: string, password: string, tenantName: string, fullName?: string) {
    if (!email?.trim() || !tenantName?.trim()) {
      throw new BadRequestException('Email, password and company name are required');
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      throw new BadRequestException('Enter a valid email address');
    }
    AuthService.checkPassword(password);
    const cleanEmail = email.trim().toLowerCase();

    const passwordHash = await bcrypt.hash(password, 10);
    const { token, tokenHash, expiresAt } = this.newSession();

    try {
      const result = await this.db.queryNoContext(
        'SELECT out_user_id, out_tenant_id FROM auth_sign_up($1, $2, $3, $4, $5, $6)',
        [cleanEmail, passwordHash, tenantName.trim(), tokenHash, expiresAt, fullName?.trim() || null]
      );
      const { out_user_id: id, out_tenant_id: tenantId } = result.rows[0];
      return { id, email: cleanEmail, token, tenantId, companies: await this.getUserCompanies(id) };
    } catch (err: any) {
      if (err?.code === '23505') {
        throw new BadRequestException('User already exists');
      }
      throw err;
    }
  }

  newSession() {
    const tokenBytes = randomBytes(32);
    return {
      token: tokenBytes.toString('hex'),
      tokenHash: createHash('sha256').update(tokenBytes).digest('hex'),
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    };
  }

  /** Checks an email and password; returns the user row or throws 401. */
  async verifyPassword(email: string, password: string) {
    const userResult = await this.db.queryNoContext(
      'SELECT id, email, password_hash FROM auth_find_user($1)',
      [String(email ?? '').trim().toLowerCase()]
    );
    if (userResult.rows.length === 0 || typeof password !== 'string') {
      throw new UnauthorizedException('Invalid credentials');
    }
    const user = userResult.rows[0];
    if (!(await bcrypt.compare(password, user.password_hash))) {
      throw new UnauthorizedException('Invalid credentials');
    }
    return user as { id: string; email: string };
  }

  async signIn(email: string, password: string, ip?: string) {
    let user: { id: string; email: string };
    try {
      user = await this.verifyPassword(email, password);
    } catch (err) {
      if (err instanceof UnauthorizedException) await this.logSignIn(email, false, ip);
      throw err;
    }
    const { token, tokenHash, expiresAt } = this.newSession();
    await this.db.queryNoContext('SELECT auth_create_session($1, $2, $3)', [
      user.id,
      tokenHash,
      expiresAt,
    ]);

    const companies = await this.getUserCompanies(user.id);
    if (companies.length === 0) {
      // Every membership is deactivated: don't leave a session behind.
      await this.signOut(token);
      throw new UnauthorizedException('Your access to this company has been turned off. Ask an admin.');
    }

    await this.logSignIn(user.email, true, ip);

    return {
      id: user.id,
      email: user.email,
      token,
      companies,
      tenants: companies.map((c) => c.id),
      // The web app opens the first company; people in several switch from the profile menu.
      tenantId: companies[0].id,
    };
  }

  /** Into the activity log of the person's companies (ADM-10). A log that cannot be written never stops a sign-in. */
  private async logSignIn(email: string, ok: boolean, ip?: string) {
    await this.db.queryNoContext('SELECT activity_log_signin($1, $2, $3)', [email, ok, ip ?? null]).catch((err) => console.error('Could not log a sign-in', err instanceof Error ? err.message : err));
  }

  async signOut(token: string) {
    if (!token || !/^[0-9a-f]+$/i.test(token)) return;
    const tokenHash = createHash('sha256').update(token, 'hex').digest('hex');
    await this.db.queryNoContext('SELECT auth_end_session($1)', [tokenHash]);
  }

  async getUserCompanies(userId: string): Promise<{ id: string; name: string; role: string }[]> {
    const result = await this.db.queryNoContext('SELECT id, name, role FROM auth_user_companies($1)', [userId]);
    return result.rows;
  }

  async validateSession(token: string) {
    const tokenHash = createHash('sha256').update(token, 'hex').digest('hex');

    const result = await this.db.queryNoContext(
      'SELECT auth_session_user($1) AS user_id',
      [tokenHash]
    );

    const userId = result.rows[0]?.user_id;
    if (!userId) {
      throw new UnauthorizedException('Invalid or expired token');
    }
    return userId;
  }

  /** The person's role in a company, or null when they are not an active member of it. */
  async roleIn(userId: string, tenantId: string): Promise<string | null> {
    return (await this.getUserCompanies(userId)).find((c) => c.id === tenantId)?.role ?? null;
  }

  async getUserTenants(userId: string): Promise<string[]> {
    const result = await this.db.queryNoContext(
      'SELECT t AS tenant_id FROM auth_user_tenants($1) AS t',
      [userId]
    );

    return result.rows.map((r: { tenant_id: string }) => r.tenant_id);
  }
}
