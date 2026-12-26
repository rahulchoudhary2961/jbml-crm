import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { lockInScope, withCompanyWide } from './access.js';
import { UUID } from './list-sql.js';
import { moveToBin } from './recycle.js';
import { bulkObservers, type ObserverMode } from '../collab/observers.js';
import type { DatabaseService } from '../database/database.service.js';

export const MAX_BULK = 5000;
type Table = 'contacts' | 'companies' | 'invoices';
const BIN = { contacts: 'contacts', companies: 'companies', invoices: 'invoices' } as const;

/** The records a bulk action applies to: the ticked ids, or everything the list's filters match. */
export async function recordIds(body: { ids?: unknown; filter?: Record<string, unknown> }, idsMatching: (filter: Record<string, unknown>) => Promise<string[]>): Promise<string[]> {
  const ids =
    body?.filter && typeof body.filter === 'object'
      ? await idsMatching(body.filter)
      : Array.isArray(body?.ids)
        ? [...new Set(body.ids.filter((x): x is string => typeof x === 'string' && UUID.test(x)))]
        : [];
  if (ids.length === 0) throw new BadRequestException('Choose at least one record');
  if (ids.length > MAX_BULK) throw new BadRequestException(`Choose at most ${MAX_BULK.toLocaleString('en-IN')} records at a time`);
  return ids;
}

/**
 * Hand over or delete many records at once (CRM-34): the ticked ids, or everything a list's filter matches. Only records the person may
 * edit are changed; the rest are named and left as they were. A hand-over runs company-wide on exactly the locked ids, because the database
 * refuses a row the person could no longer see afterwards. A delete moves records to the recycle bin.
 */
export async function bulkRecords(
  db: DatabaseService,
  ctx: { tenantId: string; userId: string },
  table: Table,
  body: { ids?: unknown; filter?: Record<string, unknown>; action?: string; owner_id?: string | null; visible_to_all?: unknown; user_ids?: unknown; mode?: ObserverMode },
  idsMatching: (filter: Record<string, unknown>) => Promise<string[]>,
  /** Extra SQL a delete must satisfy, for records only some of which can be deleted (an invoice is cancelled, not deleted). */
  deleteWhere = ''
) {
  if (body?.action === 'observers') {
    const kind = table === 'contacts' ? 'contact' : table === 'companies' ? 'company' : 'invoice';
    const { updated, skipped } = await bulkObservers(db, ctx, kind, await recordIds(body, idsMatching), body.user_ids, body.mode);
    return { updated, skipped };
  }
  // Invoices have no "visible to everyone" choice on their screens, so only contacts and companies take it.
  const actions = table === 'invoices' ? ['assign', 'delete'] : ['assign', 'delete', 'visibility'];
  if (!actions.includes(body?.action ?? '')) throw new BadRequestException(table === 'invoices' ? 'action must be assign, observers or delete' : 'action must be assign, observers, delete or visibility');
  if (body.action === 'visibility' && typeof body.visible_to_all !== 'boolean') throw new BadRequestException('Visible to everyone must be yes or no');
  const ids = await recordIds(body, idsMatching);
  const owner = body.owner_id ?? null;
  if (body.action === 'assign' && owner !== null && !UUID.test(owner)) throw new BadRequestException('owner_id must be a person');

  return db.transaction(async (client) => {
    if (body.action === 'assign' && owner !== null) {
      const ok = await client.query(`SELECT 1 FROM tenant_members() WHERE id = $1 AND status = 'active'`, [owner]);
      if (ok.rows.length === 0) throw new BadRequestException('Hand the records to someone active in the team');
    }
    const locked = await lockInScope(client, table, ids);
    let done: string[];
    if (body.action === 'assign') {
      await withCompanyWide(client, () => client.query(`UPDATE ${table} SET owner_id = $2, updated_at = now() WHERE id = ANY($1::uuid[])`, [locked, owner]));
      done = locked;
    } else if (body.action === 'visibility') {
      // Hiding a record can take it out of the person's own reach (a "shared" role), so it runs like a hand-over.
      await withCompanyWide(client, () => client.query(`UPDATE ${table} SET visible_to_all = $2, updated_at = now() WHERE id = ANY($1::uuid[])`, [locked, body.visible_to_all]));
      done = locked;
    } else {
      try {
        done = await moveToBin(client, BIN[table], locked, ctx.userId, deleteWhere);
      } catch (err) {
        // The delete guard refuses a record the person's role may not delete: say so, and leave all of them as they were.
        if (err instanceof Error && /permission to delete/i.test(err.message)) throw new ForbiddenException('You do not have permission to delete one of these records, so none were deleted');
        throw err;
      }
    }
    const left = new Set(ids.filter((id) => !done.includes(id)));
    return { updated: done.length, skipped: [...left].map((id) => ({ id, reason: 'You cannot change this one, or it is already gone' })) };
  }, ctx);
}
