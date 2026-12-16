import { ForbiddenException } from '@nestjs/common';
import type { DatabaseService } from '../database/database.service.js';

/** Whether this person is the owner or an admin of the company (roles beyond these arrive with ADM-05). */
export async function isAdmin(db: DatabaseService, tenantId: string, userId: string): Promise<boolean> {
  const r = await db.query('SELECT role FROM tenant_members() WHERE id = $1', [userId], { tenantId });
  return ['owner', 'admin'].includes(r.rows[0]?.role);
}

/** Settings that change how the whole company works are for the owner and admins only. */
export async function requireAdmin(db: DatabaseService, req: { tenantId: string; userId: string }, what: string): Promise<void> {
  if (!(await isAdmin(db, req.tenantId, req.userId))) throw new ForbiddenException(`Only the owner or an admin can ${what}`);
}
