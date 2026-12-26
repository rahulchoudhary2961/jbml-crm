import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { requireRight } from '../common/access.js';

type Ctx = { tenantId: string; userId: string };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The latest this many are kept in a company. */
export const TEST_LOGS_KEPT = 200;
/** May this person read what the test said of the deal: they see the deal, or ran the test themselves. */
const SEEN = `(COALESCE(t.created_by = $1, false) OR EXISTS (SELECT 1 FROM deals d WHERE d.id = t.deal_id))`;
const HEAD = `t.id, t.name, t.pipeline_id, t.pipeline_name, t.errors, t.created_at, t.deal_id, CASE WHEN ${SEEN} THEN t.deal_name END AS deal_name, ${SEEN} AS seen,
  (SELECT COALESCE(m.full_name, m.email) FROM tenant_members() m WHERE m.id = t.created_by) AS created_by_name`;

/** The saved logs of test mode (CRM-44): one for each test run, with every step and error. */
@Injectable()
export class AutomationTestLogsService {
  constructor(private db: DatabaseService) {}

  async list(ctx: Ctx) {
    await requireRight(this.db, ctx, 'crm_settings', 'see test logs');
    return { items: (await this.db.query(`SELECT ${HEAD} FROM automation_test_logs t ORDER BY t.created_at DESC, t.id LIMIT ${TEST_LOGS_KEPT}`, [ctx.userId], ctx)).rows, kept: TEST_LOGS_KEPT };
  }

  async get(ctx: Ctx, id: string) {
    await requireRight(this.db, ctx, 'crm_settings', 'see test logs');
    const row = UUID.test(id) ? (await this.db.query(`SELECT ${HEAD}, CASE WHEN ${SEEN} THEN t.steps ELSE '[]' END AS steps FROM automation_test_logs t WHERE t.id = $2`, [ctx.userId, id], ctx)).rows[0] : null;
    if (!row) throw new NotFoundException('That test log was not found');
    return row;
  }

  async rename(ctx: Ctx, id: string, nameRaw: unknown) {
    await this.get(ctx, id);
    const name = typeof nameRaw === 'string' ? nameRaw.trim() : '';
    if (!name || name.length > 200) throw new BadRequestException('Give the log a name (1 to 200 characters)');
    await this.db.query(`UPDATE automation_test_logs SET name = $2 WHERE id = $1`, [id, name], ctx);
    return this.get(ctx, id);
  }

  async remove(ctx: Ctx, id: string) {
    await this.get(ctx, id);
    await this.db.query(`DELETE FROM automation_test_logs WHERE id = $1`, [id], ctx);
    return { deleted: true };
  }
}
