import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { Pool, PoolClient, types } from 'pg';
import { causedBy, requestWho } from '../common/request-context.js';

export type DbContext = { tenantId?: string; userId?: string; system?: boolean };

@Injectable()
export class DatabaseService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(DatabaseService.name);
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
      // Waiting for a free connection under load is better than failing the request after 2 s.
      connectionTimeoutMillis: 10_000,
    });
    // The database closing a connection (a restart, a network drop) costs at most the request that was using it: the pool drops that
    // connection and opens another for the next query. With nobody listening, Node takes it for a crash and ends the whole API, timers
    // and jobs included. The pool listens only to connections that are idle, so each one also gets a listener of its own.
    this.pool.on('connect', (client) => client.on('error', (err) => this.log.warn(`A database connection was lost: ${err.message}`)));
    this.pool.on('error', () => undefined);
  }

  /**
   * Sets who is asking for this transaction. The person comes from the call, or else from the request being handled
   * (only when it is for the same company). With no person at all (the public web form, timers, the assignment
   * engine) the work is the system's and sees every record; roles (ADM-05) apply to people.
   */
  private async setContext(client: PoolClient, context?: DbContext) {
    const tenantId = context?.tenantId;
    const known = requestWho.getStore();
    const userId = context?.userId ?? (known && known.tenantId === tenantId ? known.userId : undefined);
    // One round trip, whatever is set.
    const sets: string[] = [];
    const values: string[] = [];
    if (tenantId) sets.push(`set_config('app.tenant_id', $${values.push(tenantId)}, true)`);
    if (userId) sets.push(`set_config('app.user_id', $${values.push(userId)}, true)`);
    if (context?.system || !userId) sets.push("set_config('app.system', 'on', true)");
    // A rule or a workflow at work: the events its changes cause say so (CRM-44, CRM-46).
    const cause = causedBy.getStore();
    if (cause) sets.push(`set_config('app.chain', $${values.push(cause.chain.join(','))}, true)`, `set_config('app.chain_by', $${values.push(cause.by ?? '')}, true)`);
    // PostgreSQL's just-in-time compiler is for long analytic queries. Every query here carries row-level-security sub-plans, which
    // push its estimated cost over the JIT threshold, and compiling them took 30 s for a query that runs in 0.4 s without it. Set per
    // transaction, in the same round trip, because a connection pooler may refuse startup options or share one session between users.
    sets.push("set_config('jit', 'off', true)");
    await client.query(`SELECT ${sets.join(', ')}`, values);
  }

  /** Undoes a failed transaction. On a lost connection this fails too, and the first error is the one worth reporting. */
  private async rollBack(client: PoolClient) {
    await client.query('ROLLBACK').catch(() => undefined);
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
    context?: DbContext
  ) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      await this.setContext(client, context);

      const result = await client.query(sql, params);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await this.rollBack(client);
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
    context?: DbContext
  ): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      await this.setContext(client, context);

      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await this.rollBack(client);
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
      await client.query("SELECT set_config('jit', 'off', false)");
      return await client.query(sql, params);
    } finally {
      client.release();
    }
  }
}
