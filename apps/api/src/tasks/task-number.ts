import { withCompanyWide } from '../common/access.js';

type Q = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };

/**
 * The next task number of a company ("Task #214"). Every way of making a task takes it here, inside the caller's transaction.
 * The counter never falls behind the numbers already in use (tasks made before the counter, or by an older path), and the check
 * sees every task of the company, not only those this person may see.
 */
export async function nextTaskNumber(client: Q, tenantId: string): Promise<number> {
  const r = await withCompanyWide(client, () =>
    client.query(
      `INSERT INTO task_counters (tenant_id, last_number)
       VALUES ($1, (SELECT COALESCE(max(number), 0) FROM tasks WHERE tenant_id = $1) + 1)
       ON CONFLICT (tenant_id) DO UPDATE SET last_number =
         GREATEST(task_counters.last_number, (SELECT COALESCE(max(number), 0) FROM tasks WHERE tenant_id = $1)) + 1
       RETURNING last_number`,
      [tenantId]
    )
  );
  return Number(r.rows[0].last_number);
}
