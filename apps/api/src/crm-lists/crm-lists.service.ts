import { BadRequestException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { showDeleted } from '../common/recycle.js';
import { companyWide } from '../common/access.js';

/** The dropdown lists a company edits (CRM-27), and the record fields that store each one's value. */
export const LISTS = {
  source: [
    { table: 'leads', column: 'source' },
    { table: 'deals', column: 'source' },
    // Rules match a lead's source by name, so a rename must reach them too.
    { table: 'assignment_rules', column: 'source_match' },
  ],
  contact_type: [{ table: 'contacts', column: 'contact_type' }],
  company_type: [{ table: 'companies', column: 'company_type' }],
  industry: [{ table: 'companies', column: 'industry' }],
  company_size: [{ table: 'companies', column: 'company_size' }],
  deal_type: [{ table: 'deals', column: 'deal_type' }],
  salutation: [
    { table: 'leads', column: 'salutation' },
    { table: 'contacts', column: 'salutation' },
  ],
  call_result: [],
} as const;
export type ListKey = keyof typeof LISTS;
export const MAX_LIST_ITEMS = 100;
/** assignment_rules.source_match is VARCHAR(50), so no value is longer than that. */
export const MAX_NAME = 50;

/**
 * Per-company dropdown lists. Records store the value's name, so imports, web forms and older code that
 * write plain text keep working; renaming a value rewrites every record that holds it in one transaction.
 */
@Injectable()
export class CrmListsService {
  constructor(private db: DatabaseService) {}

  /** Every list with its values, how many records use each, and values records hold that the list lacks. */
  async list(tenantId: string) {
    const rows = (await this.db.query(`SELECT id, list, name, position, is_system, default_name FROM crm_lists ORDER BY list, position`, [], { tenantId })).rows;
    const lists: Record<string, { items: Record<string, unknown>[]; unlisted: { name: string; count: number }[] }> = {};
    for (const key of Object.keys(LISTS) as ListKey[]) {
      const usage = new Map<string, { name: string; count: number }>();
      for (const t of LISTS[key]) {
        const r = await this.db.query(
          `SELECT min(trim(${t.column})) AS name, count(*)::int AS n FROM ${t.table} WHERE trim(COALESCE(${t.column}, '')) <> '' GROUP BY lower(trim(${t.column}))`,
          [],
          { tenantId }
        );
        for (const u of r.rows) {
          const k = String(u.name).toLowerCase();
          usage.set(k, { name: usage.get(k)?.name ?? u.name, count: (usage.get(k)?.count ?? 0) + u.n });
        }
      }
      const items = rows.filter((r) => r.list === key).map((r) => ({ ...r, in_use: usage.get(String(r.name).toLowerCase())?.count ?? 0 }));
      const listed = new Set(items.map((i) => String(i.name).toLowerCase()));
      lists[key] = { items, unlisted: [...usage.entries()].filter(([k]) => !listed.has(k)).map(([, v]) => v).sort((a, b) => b.count - a.count).slice(0, 50) };
    }
    return { lists, max_items: MAX_LIST_ITEMS, max_name: MAX_NAME };
  }

  /**
   * Replaces one list. Values keep their id when renamed or moved; a rename rewrites the records that hold the old name
   * (one statement per field, so two values can swap names). Default sources cannot be removed.
   */
  async save(ctx: { tenantId: string; userId?: string }, list: string, body: { items?: unknown }) {
    if (!(list in LISTS)) throw new BadRequestException('Unknown list');
    const key = list as ListKey;
    const incoming = Array.isArray(body?.items) ? (body.items as Record<string, unknown>[]) : null;
    if (!incoming) throw new BadRequestException('Send the values in order');
    if (incoming.length > MAX_LIST_ITEMS) throw new BadRequestException(`A list can have at most ${MAX_LIST_ITEMS} values`);

    await this.db.transaction(async (client) => {
      // A rename reaches records in the recycle bin too, so a restored record is not left with the old name.
      await showDeleted(client);
      await companyWide(client);
      const existing = new Map<string, { id: string; name: string; is_system: boolean }>(
        (await client.query(`SELECT id, name, is_system FROM crm_lists WHERE list = $1 FOR UPDATE`, [key])).rows.map((r: { id: string; name: string; is_system: boolean }) => [r.id, r])
      );
      const seen = new Set<string>();
      const names = new Set<string>();
      const next = incoming.map((raw, i) => {
        const name = typeof raw?.name === 'string' ? raw.name.trim().replace(/\s+/g, ' ') : '';
        if (!name) throw new BadRequestException('Every value needs a name');
        if (name.length > MAX_NAME) throw new BadRequestException(`Keep names under ${MAX_NAME} characters`);
        if (names.has(name.toLowerCase())) throw new BadRequestException(`“${name}” is in the list twice`);
        names.add(name.toLowerCase());
        const id = typeof raw?.id === 'string' && raw.id ? raw.id : null;
        if (id && !existing.has(id)) throw new BadRequestException('One of the values no longer exists. Reload and try again');
        if (id && seen.has(id)) throw new BadRequestException('A value appears twice');
        if (id) seen.add(id);
        return { id, name, position: i + 1 };
      });

      const removed = [...existing.values()].filter((e) => !seen.has(e.id));
      const system = removed.find((e) => e.is_system);
      if (system) throw new BadRequestException(`“${system.name}” is a default value: rename it, but it cannot be removed`);

      // Records follow a rename: one UPDATE per field maps every old name to its new one, so swaps work.
      const renames = next.filter((n) => n.id && existing.get(n.id)!.name !== n.name).map((n) => ({ old: existing.get(n.id!)!.name, next: n.name }));
      if (renames.length) {
        for (const t of LISTS[key]) {
          await client.query(
            `UPDATE ${t.table} SET ${t.column} = m.new_name
               FROM (SELECT unnest($1::text[]) AS old_name, unnest($2::text[]) AS new_name) m
              WHERE lower(trim(${t.table}.${t.column})) = lower(m.old_name)`,
            [renames.map((r) => r.old), renames.map((r) => r.next)]
          );
        }
        if (key === 'source') await client.query(`SELECT crm_rename_view_source($1::text[], $2::text[])`, [renames.map((r) => r.old), renames.map((r) => r.next)]);
      }

      // Names move through a temporary value first, so two values can swap names.
      await client.query(`UPDATE crm_lists SET name = '~' || id::text WHERE id = ANY($1::uuid[])`, [next.filter((n) => n.id).map((n) => n.id)]);
      if (removed.length) await client.query(`DELETE FROM crm_lists WHERE id = ANY($1::uuid[])`, [removed.map((r) => r.id)]);
      for (const n of next) {
        if (n.id) await client.query(`UPDATE crm_lists SET name = $2, position = $3 WHERE id = $1`, [n.id, n.name, n.position]);
        else await client.query(`INSERT INTO crm_lists (tenant_id, list, name, position) VALUES ($1, $2, $3, $4)`, [ctx.tenantId, key, n.name, n.position]);
      }
    }, ctx);
    return this.list(ctx.tenantId);
  }
}
