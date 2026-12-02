import { Injectable, BadRequestException, UnauthorizedException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import * as bcrypt from 'bcryptjs';
import { randomBytes } from 'crypto';

@Injectable()
export class AuthService {
  constructor(private db: DatabaseService) {}

  async signUp(email: string, password: string, tenantName: string) {
    // Validate inputs
    if (!email || !password || !tenantName) {
      throw new BadRequestException('Email, password, and tenant name are required');
    }

    // Hash password
    const passwordHash = await bcrypt.hash(password, 10);

    // Create user, tenant, and membership in one transaction
    const result = await this.db.transaction(async (client) => {
      // Check if user exists
      const userCheck = await client.query('SELECT id FROM users WHERE email = $1', [email]);
      if (userCheck.rows.length > 0) {
        throw new BadRequestException('User already exists');
      }

      // Create tenant
      const tenantResult = await client.query(
        'INSERT INTO tenants (name) VALUES ($1) RETURNING id',
        [tenantName]
      );
      const tenantId = tenantResult.rows[0].id;

      // Create user
      const userResult = await client.query(
        'INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id, email',
        [email, passwordHash]
      );
      const userId = userResult.rows[0].id;

      // Create membership with owner role
      await client.query(
        'INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $2, $3)',
        [userId, tenantId, 'owner']
      );

      // Create session token
      const tokenBytes = randomBytes(32);
      const tokenHash = require('crypto').createHash('sha256').update(tokenBytes).digest('hex');
      const token = tokenBytes.toString('hex');

      await client.query(
        'INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, $3)',
        [
          userId,
          tokenHash,
          new Date(Date.now() + 7 * 24 * 60 * 60 * 1000), // 7 days
        ]
      );

      return {
        id: userId,
        email,
        token,
        tenantId,
      };
    });

    return result;
  }

  async signIn(email: string, password: string) {
    // Find user
    const userResult = await this.db.queryNoContext(
      'SELECT id, email, password_hash FROM users WHERE email = $1',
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

    // Create session
    const tokenBytes = randomBytes(32);
    const tokenHash = require('crypto').createHash('sha256').update(tokenBytes).digest('hex');
    const token = tokenBytes.toString('hex');

    await this.db.queryNoContext(
      'INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, $3)',
      [
        user.id,
        tokenHash,
        new Date(Date.now() + 7 * 24 * 60 * 60 * 1000), // 7 days
      ]
    );

    // Get user's tenants
    const tenantResult = await this.db.queryNoContext(
      'SELECT DISTINCT tenant_id FROM memberships WHERE user_id = $1',
      [user.id]
    );

    const tenants = tenantResult.rows.map((r) => r.tenant_id);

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
    const tokenHash = require('crypto').createHash('sha256').update(token, 'hex').digest('hex');

    const result = await this.db.queryNoContext(
      'SELECT user_id FROM sessions WHERE token_hash = $1 AND expires_at > now()',
      [tokenHash]
    );

    if (result.rows.length === 0) {
      throw new UnauthorizedException('Invalid or expired token');
    }

    return result.rows[0].user_id;
  }

  async getUserTenants(userId: string): Promise<string[]> {
    const result = await this.db.queryNoContext(
      'SELECT tenant_id FROM memberships WHERE user_id = $1',
      [userId]
    );

    return result.rows.map((r) => r.tenant_id);
  }
}
