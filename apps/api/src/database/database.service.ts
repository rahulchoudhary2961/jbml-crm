import { Injectable, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { Pool, PoolClient, types } from 'pg';

@Injectable()
export class DatabaseService implements OnModuleInit, OnModuleDestroy {
  private pool: Pool;

  async onModuleInit() {
    types.setTypeParser(20, (value: string) => parseInt(value, 10));
    types.setTypeParser(23, (value: string) => parseInt(value, 10));
    types.setTypeParser(21, (value: string) => parseInt(value, 10));
    // Keep DATE columns as 'YYYY-MM-DD'; converting to a JS Date shifts them across timezones.
    types.setTypeParser(1082, (value: string) => value);

    this.pool = new Pool({
      connectionString: process.env.DATABASE_URL || 'postgresql://crm_app@localhost:5433/jbml_crm',
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 2000,
    });
  }

  async onModuleDestroy() {
    await this.pool.end();
  }

  /**
   * Execute a query with tenant context.
   * Sets app.tenant_id and app.user_id before running the query.
   */
  async query(
    sql: string,
    params: any[] = [],
    context?: { tenantId?: string; userId?: string }
  ) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      if (context?.tenantId) {
        await client.query(
          "SELECT set_config('app.tenant_id', $1, true)",
          [context.tenantId]
        );
      }

      if (context?.userId) {
        await client.query(
          "SELECT set_config('app.user_id', $1, true)",
          [context.userId]
        );
      }

      const result = await client.query(sql, params);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Execute multiple queries in a single transaction with tenant context.
   */
  async transaction<T>(
    fn: (client: PoolClient) => Promise<T>,
    context?: { tenantId?: string; userId?: string }
  ): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      if (context?.tenantId) {
        await client.query(
          "SELECT set_config('app.tenant_id', $1, true)",
          [context.tenantId]
        );
      }

      if (context?.userId) {
        await client.query(
          "SELECT set_config('app.user_id', $1, true)",
          [context.userId]
        );
      }

      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Query without tenant context (for user/tenant lookups during sign-in).
   */
  async queryNoContext(sql: string, params: any[] = []) {
    const client = await this.pool.connect();
    try {
      return await client.query(sql, params);
    } finally {
      client.release();
    }
  }
}
