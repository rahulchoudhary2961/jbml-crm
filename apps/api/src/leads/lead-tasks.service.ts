import { BadRequestException, Injectable } from '@nestjs/common';
import { LeadsService } from './leads.service.js';
import { TasksService } from '../tasks/tasks.service.js';

/**
 * "Create a task" for the selected leads (Bitrix24 group action, crm-modules.md §2.3). Our tasks link to one record,
 * so each selected lead gets its own task, linked to it and shown on its history.
 */
@Injectable()
export class LeadTasksService {
  constructor(
    private leads: LeadsService,
    private tasks: TasksService
  ) {}

  async createForLeads(
    ctx: { tenantId: string; userId: string },
    body: { ids?: string[]; filter?: Record<string, unknown>; title?: string; description?: string; deadline?: string | null; responsible_id?: string }
  ) {
    const title = typeof body?.title === 'string' ? body.title.trim() : '';
    if (!title) throw new BadRequestException('Give the task a title');
    const ids = await this.leads.resolveIds(ctx, body);
    if (ids.length > 200) throw new BadRequestException('Create tasks for at most 200 leads at a time');
    let created = 0;
    for (const id of ids) {
      const lead = await this.leads.getLead(ctx.tenantId, id);
      if (!lead) continue;
      await this.tasks.createTask(ctx, {
        title: `${title}: ${lead.name}`.slice(0, 200),
        description: body.description ?? null,
        deadline: body.deadline ?? null,
        responsible_id: body.responsible_id || lead.owner_id || ctx.userId,
        related_type: 'lead',
        related_id: id,
      });
      created++;
    }
    return { created };
  }
}
