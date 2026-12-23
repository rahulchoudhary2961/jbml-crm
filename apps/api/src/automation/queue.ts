import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service.js';

/**
 * The job queue the automation engine runs on. Today it is a Postgres table (crm_jobs) swept by a timer, the pattern every timer in
 * this API uses; the interface is small on purpose so BullMQ (or another queue) can take its place without touching the engine.
 *
 * Every job carries its company. Enqueueing is idempotent: the same key in the same company is one job. A job is claimed by one
 * worker at a time (FOR UPDATE SKIP LOCKED) and leased; a job whose lease runs out is claimed again.
 */
export type NewJob = { tenantId: string; kind: string; payload: Record<string, unknown>; runAt?: Date; key: string; maxAttempts?: number };
export type Job = { id: string; tenantId: string; kind: string; payload: Record<string, any>; runAt: Date; attempts: number; maxAttempts: number };

export interface JobQueue {
  /** Adds a job once per key. With a transaction client, the job is part of that transaction. */
  enqueue(job: NewJob, client?: PoolClient): Promise<void>;
  claim(now: Date, limit: number, tenants?: string[]): Promise<Job[]>;
  complete(job: Job, now: Date): Promise<void>;
  /** Tries again later (backing off) until max attempts, then marks the job failed with the reason. */
  fail(job: Job, error: string, now: Date): Promise<void>;
}

export type JobHandler = (job: Job, now: Date) => Promise<void>;

@Injectable()
export class PgJobQueue implements JobQueue {
  constructor(private db: DatabaseService) {}

  async enqueue(job: NewJob, client?: PoolClient) {
    const sql = `INSERT INTO crm_jobs (tenant_id, kind, payload, run_at, idempotency_key, max_attempts) VALUES ($1, $2, $3, $4, $5, $6)
                 ON CONFLICT (tenant_id, idempotency_key) DO NOTHING`;
    const params = [job.tenantId, job.kind, JSON.stringify(job.payload), (job.runAt ?? new Date()).toISOString(), job.key, job.maxAttempts ?? 3];
    if (client) await client.query(sql, params);
    else await this.db.query(sql, params, { tenantId: job.tenantId, system: true });
  }

  async claim(now: Date, limit: number, tenants?: string[]): Promise<Job[]> {
    const r = await this.db.queryNoContext(`SELECT * FROM crm_jobs_claim($1::timestamptz, $2, $3::uuid[], 300)`, [now.toISOString(), limit, tenants ?? null]);
    return r.rows.map((x) => ({ id: x.id, tenantId: x.tenant_id, kind: x.kind, payload: x.payload, runAt: x.run_at, attempts: x.attempts, maxAttempts: x.max_attempts }));
  }

  /** Removes old finished jobs (done after 30 days, failed after 90), in every company or only in `tenants` (tests). */
  async prune(now: Date, tenants?: string[]): Promise<number> {
    return (await this.db.queryNoContext(`SELECT crm_jobs_prune($1::timestamptz, $2::uuid[]) AS n`, [now.toISOString(), tenants ?? null])).rows[0].n;
  }

  async complete(job: Job, now: Date) {
    await this.db.query(`UPDATE crm_jobs SET status = 'done', finished_at = $2, locked_until = NULL WHERE id = $1`, [job.id, now.toISOString()], { tenantId: job.tenantId, system: true });
  }

  async fail(job: Job, error: string, now: Date) {
    const last = job.attempts >= job.maxAttempts;
    // 1 minute, then 5, then 25.
    const retryAt = new Date(now.getTime() + 60_000 * 5 ** (job.attempts - 1));
    await this.db.query(
      `UPDATE crm_jobs SET status = $2, last_error = left($3, 1000), run_at = CASE WHEN $2 = 'queued' THEN $4::timestamptz ELSE run_at END,
              finished_at = CASE WHEN $2 = 'failed' THEN $5::timestamptz END, locked_until = NULL WHERE id = $1`,
      [job.id, last ? 'failed' : 'queued', error, retryAt.toISOString(), now.toISOString()],
      { tenantId: job.tenantId, system: true }
    );
  }
}

/**
 * Runs due jobs: claims a batch, hands each to its kind's handler, and records the outcome. A handler that throws fails only its own
 * job; the rest of the batch goes on. Keeps claiming until nothing is due or `max` jobs have run, so work a job schedules "now" (the
 * next rule in a chain) runs in the same sweep.
 */
export class JobWorker {
  constructor(private queue: JobQueue, private handlers: Record<string, JobHandler>) {}

  /** Adds a kind's handler after construction (another module's engine, so there is still only one worker claiming this table). */
  register(kind: string, handler: JobHandler) {
    this.handlers[kind] = handler;
  }

  async drain(now: Date, tenants?: string[], max = 500): Promise<number> {
    let done = 0;
    while (done < max) {
      const jobs = await this.queue.claim(now, Math.min(50, max - done), tenants);
      if (!jobs.length) break;
      for (const job of jobs) {
        const handler = this.handlers[job.kind];
        try {
          if (!handler) throw new Error(`No handler for ${job.kind}`);
          await handler(job, now);
          await this.queue.complete(job, now);
        } catch (err) {
          await this.queue.fail(job, err instanceof Error ? err.message : String(err), now).catch(() => {});
        }
        done++;
      }
    }
    return done;
  }
}
