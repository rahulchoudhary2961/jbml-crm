import { Injectable, BadRequestException, UnauthorizedException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import bcrypt from 'bcryptjs';
import { createHash, randomBytes } from 'crypto';

@Injectable()
export class AuthService {
  constructor(private db: DatabaseService) {}

  async signUp(email: string, password: string, tenantName: string) {
    // Validate inputs
    if (!email || !password || !tenantName) {
      throw new BadRequestException('Email, password, and tenant name are required');
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const { token, tokenHash, expiresAt } = this.newSession();

    try {
      const result = await this.db.queryNoContext(
        'SELECT out_user_id, out_tenant_id FROM auth_sign_up($1, $2, $3, $4, $5)',
        [email, passwordHash, tenantName, tokenHash, expiresAt]
      );
      const { out_user_id: id, out_tenant_id: tenantId } = result.rows[0];
      return { id, email, token, tenantId };
    } catch (err: any) {
      if (err?.code === '23505') {
        throw new BadRequestException('User already exists');
      }
      throw err;
    }
  }

  private newSession() {
    const tokenBytes = randomBytes(32);
    return {
      token: tokenBytes.toString('hex'),
      tokenHash: createHash('sha256').update(tokenBytes).digest('hex'),
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    };
  }

  async signIn(email: string, password: string) {
    const userResult = await this.db.queryNoContext(
      'SELECT id, email, password_hash FROM auth_find_user($1)',
      [email]
    );

    if (userResult.rows.length === 0) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const user = userResult.rows[0];

    // Check password
    const passwordValid = await bcrypt.compare(password, user.password_hash);
    if (!passwordValid) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const { token, tokenHash, expiresAt } = this.newSession();
    await this.db.queryNoContext('SELECT auth_create_session($1, $2, $3)', [
      user.id,
      tokenHash,
      expiresAt,
    ]);

    const tenants = await this.getUserTenants(user.id);

    return {
      id: user.id,
      email: user.email,
      token,
      tenants,
      // For now, default to first tenant. In production, user selects one.
      tenantId: tenants[0],
    };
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

  async getUserTenants(userId: string): Promise<string[]> {
    const result = await this.db.queryNoContext(
      'SELECT t AS tenant_id FROM auth_user_tenants($1) AS t',
      [userId]
    );

    return result.rows.map((r: { tenant_id: string }) => r.tenant_id);
  }
}
