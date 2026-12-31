import type { PoolClient } from 'pg';

/**
 * The company's two settings for a deal's expected close date. `planned` is what a new deal gets when none is given,
 * `onFinish` what a deal gets when it is won or lost. Each is null while its setting is off. Days are Indian days.
 */
export async function closeDateRules(client: PoolClient): Promise<{ planned: string | null; onFinish: string | null }> {
  const r = await client.query(
    `SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date + deal_cycle_days, 'YYYY-MM-DD') AS planned,
            CASE WHEN close_date_on_finish THEN to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') END AS "onFinish"
       FROM crm_settings`
  );
  return r.rows[0] ?? { planned: null, onFinish: null };
}
