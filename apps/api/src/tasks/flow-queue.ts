import { BadRequestException } from '@nestjs/common';
import type { Q } from './task-access.js';
import { inWorkingDays } from './working-days.js';

/** Who gets the next task sent to a flow (TSK-20). The flow's row is locked, so two tasks sent at once go to two people in turn. */
export async function takeFromFlow(client: Q, flowId: string) {
  const f = (await client.query(`SELECT * FROM task_flows WHERE id = $1 FOR UPDATE`, [flowId])).rows[0];
  if (!f) throw new BadRequestException('That flow does not exist');
  if (!f.active) throw new BadRequestException(`The flow “${f.name}” is switched off`);
  const out = { id: f.id as string, name: f.name as string, project_id: f.project_id as string | null, deadline: await inWorkingDays(client, f.planned_days), responsible_id: f.owner_id as string, waiting: f.distribution !== 'queue' };
  if (f.distribution === 'queue') {
    const members = (await client.query(
      `SELECT m.user_id FROM task_flow_members m JOIN tenant_members() p ON p.id = m.user_id AND p.status = 'active' WHERE m.flow_id = $1 ORDER BY m.position, m.user_id`, [flowId]
    )).rows.map((r) => r.user_id as string);
    if (!members.length) throw new BadRequestException(`Nobody in the flow “${f.name}” can take tasks. Add people to it.`);
    out.responsible_id = members[(members.indexOf(f.last_user_id) + 1) % members.length];
    // The person sending a task may not change the flow itself; its turn moves on all the same.
    await client.query(`UPDATE task_flows SET last_user_id = $2 WHERE id = $1`, [flowId, out.responsible_id]);
  }
  return out;
}
