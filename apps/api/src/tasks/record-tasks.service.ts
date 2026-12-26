import { BadRequestException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { TasksService } from './tasks.service.js';

/** How each kind of record is named in a task's title, and where it lives. */
const RECORDS = {
  deal: { table: 'deals', name: 'name' },
  contact: { table: 'contacts', name: `concat_ws(' ', first_name, last_name)` },
  company: { table: 'companies', name: 'name' },
} as const;

export const MAX_TASK_RECORDS = 200;

export type BulkTaskBody = { ids?: unknown; filter?: Record<string, unknown>; title?: string; deadline?: string | null; responsible_id?: string };

/**
 * "Create a task" for the selected deals, contacts or companies (Bitrix24 group action, crm-modules.md §2.3), as leads already have:
 * a task links to one record, so each gets its own. Records the person may not see are not found and get none.
 */
@Injectable()
export class RecordTasksService {
  constructor(
    private db: DatabaseService,
    private tasks: TasksService
  ) {}

  async create(ctx: { tenantId: string; userId: string }, type: keyof typeof RECORDS, ids: string[], body: BulkTaskBody) {
    const title = typeof body?.title === 'string' ? body.title.trim() : '';
    if (!title) throw new BadRequestException('Give the task a title');
    if (ids.length > MAX_TASK_RECORDS) throw new BadRequestException(`Create tasks for at most ${MAX_TASK_RECORDS} records at a time`);
    const { table, name } = RECORDS[type];
    const found = await this.db.query(`SELECT id, ${name} AS name, owner_id FROM ${table} WHERE id = ANY($1::uuid[]) ORDER BY 2`, [ids], ctx);
    for (const r of found.rows) {
      await this.tasks.createTask(ctx, {
        title: `${title}: ${r.name}`.slice(0, 200),
        deadline: body.deadline ?? null,
        responsible_id: body.responsible_id || r.owner_id || ctx.userId,
        related_type: type,
        related_id: r.id,
      }, { enforceCustom: false });
    }
    return { created: found.rows.length };
  }
}
