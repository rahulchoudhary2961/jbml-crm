type Q = { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> };

/** The kinds of record the recycle bin holds, and the table of each (CRM-29). Only quotes are deleted from the invoices table; invoices are cancelled. */
export const BIN_TABLES = { lead: 'leads', deal: 'deals', contact: 'contacts', company: 'companies', quote: 'invoices', item: 'crm_items', task: 'tasks' } as const;
export type BinType = keyof typeof BIN_TABLES;

/**
 * Makes the rest of this transaction see records in the recycle bin. Row-level security hides them from every normal query;
 * the bin itself, and anything that would otherwise break a foreign key (removing a stage, a pipeline), must see them.
 */
export const showDeleted = (client: Q) => client.query(`SELECT set_config('app.show_deleted', 'on', true)`);

/**
 * Moves records to the recycle bin instead of destroying them: they keep their timeline, products and links, and can be
 * restored for 30 days. The setting is on because a row-level security UPDATE cannot make a row invisible to its own session.
 * Returns the ids that moved (records already in the bin are left alone).
 */
export async function moveToBin(client: Q, table: (typeof BIN_TABLES)[BinType], ids: string[], userId?: string, extraWhere = ''): Promise<string[]> {
  if (ids.length === 0) return [];
  await showDeleted(client);
  const r = await client.query(
    `UPDATE ${table} SET deleted_at = now(), deleted_by = $2 WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL ${extraWhere} RETURNING id`,
    [ids, userId ?? null]
  );
  return r.rows.map((x) => x.id as string);
}
