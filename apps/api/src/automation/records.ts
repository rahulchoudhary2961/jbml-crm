import type { AutoEntity } from './catalogue.js';
import { shownCustom } from './custom.js';

export type Q = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };
export type StageRow = { key: string; name: string; position: number; semantic: 'open' | 'won' | 'lost' };

export const TABLE: Record<AutoEntity, 'leads' | 'deals' | 'invoices' | 'crm_items'> = { lead: 'leads', deal: 'deals', quote: 'invoices', invoice: 'invoices', item: 'crm_items' };
export const WHAT: Record<AutoEntity, string> = { lead: 'lead', deal: 'deal', quote: 'quote', invoice: 'invoice', item: 'item' };
export const LINK = (entity: AutoEntity, id: string) => (entity === 'lead' ? `/leads?open=${id}` : entity === 'deal' ? `/deals/${id}` : entity === 'item' ? `/records/item/${id}` : `/invoices?open=${id}`);

/** The record as the current session may see it (null when it cannot, or it is in the recycle bin). */
export async function loadRecord(q: Q, entity: AutoEntity, id: string): Promise<Record<string, any> | null> {
  if (entity === 'lead') return (await q.query(`SELECT * FROM leads WHERE id = $1 AND deleted_at IS NULL`, [id])).rows[0] ?? null;
  if (entity === 'deal') return (await q.query(`SELECT d.*, COALESCE(d.company_id, c.company_id) AS company_id FROM deals d LEFT JOIN contacts c ON c.id = d.contact_id WHERE d.id = $1 AND d.deleted_at IS NULL`, [id])).rows[0] ?? null;
  if (entity === 'item') return (await q.query(`SELECT * FROM crm_items WHERE id = $1 AND deleted_at IS NULL`, [id])).rows[0] ?? null;
  return (await q.query(`SELECT * FROM invoices WHERE id = $1 AND invoice_type = $2 AND deleted_at IS NULL`, [id, entity])).rows[0] ?? null;
}

/** Where the record sits: a lead's stage code, a deal's stage (or "won", "lost" or one of the further lost stages), an item's stage, a document's stage. */
export const stageOf = (entity: AutoEntity, record: Record<string, any>): string | null =>
  (entity === 'lead' ? record.status
    : entity === 'deal' && record.status === 'lost' ? record.lost_stage_id ?? 'lost'
    : entity === 'deal' && record.status === 'won' ? 'won'
    : record.stage_id) ?? null;
/** The sub-group a stage belongs to: a deal's pipeline, an item's record type. automation_rules/_runs keep this in their
 * "pipeline_id" column for both (113): renaming it is not worth rewriting every query that already says
 * "pipeline_id IS NOT DISTINCT FROM $n". */
export const pipelineOf = (entity: AutoEntity, record: Record<string, any>): string | null =>
  entity === 'deal' ? record.pipeline_id : entity === 'item' ? record.record_type_id : null;

/** A record kind's stages in order: lead stages by code, a pipeline's stages, a record type's stages, or the quote or invoice stages. */
export async function stagesOf(q: Q, entity: AutoEntity, pipelineId?: string | null): Promise<StageRow[]> {
  if (entity === 'lead') return (await q.query(`SELECT code AS key, name, position, semantic FROM lead_stages ORDER BY position`)).rows;
  if (entity === 'deal') {
    if (!pipelineId) return [];
    // A deal pipeline's stages are all "open"; won and lost are the deal's status, shown as final columns after them (CRM-06).
    const rows: StageRow[] = (await q.query(`SELECT id::text AS key, name, position, 'open' AS semantic FROM pipeline_stages WHERE pipeline_id = $1 ORDER BY position`, [pipelineId])).rows;
    if (!rows.length) return rows;
    const last = rows[rows.length - 1].position;
    const p = (await q.query(`SELECT won_name, lost_name FROM pipelines WHERE id = $1`, [pipelineId])).rows[0];
    const lost = (await q.query(`SELECT id::text AS key, name FROM pipeline_lost_stages WHERE pipeline_id = $1 ORDER BY position`, [pipelineId])).rows as { key: string; name: string }[];
    return [
      ...rows,
      { key: 'won', name: p.won_name, position: last + 1, semantic: 'won' },
      { key: 'lost', name: p.lost_name, position: last + 2, semantic: 'lost' },
      ...lost.map((s, i): StageRow => ({ ...s, position: last + 3 + i, semantic: 'lost' })),
    ];
  }
  if (entity === 'item') {
    if (!pipelineId) return [];
    return (await q.query(`SELECT id::text AS key, name, position, semantic FROM crm_record_type_stages WHERE record_type_id = $1 ORDER BY position`, [pipelineId])).rows;
  }
  return (await q.query(`SELECT id::text AS key, name, position, semantic FROM document_stages WHERE kind = $1 ORDER BY position`, [entity])).rows;
}

/** The people a record is linked to, for {{contact.*}}, {{company.*}} and {{owner.*}}. */
export async function related(q: Q, record: Record<string, any>) {
  const contact = record.contact_id ? (await q.query(`SELECT * FROM contacts WHERE id = $1`, [record.contact_id])).rows[0] ?? null : null;
  const companyId = record.company_id ?? contact?.company_id ?? null;
  const company = companyId ? (await q.query(`SELECT * FROM companies WHERE id = $1`, [companyId])).rows[0] ?? null : null;
  const owner = record.owner_id
    ? (await q.query(`SELECT id, COALESCE(full_name, email) AS name, email FROM tenant_members() WHERE id = $1`, [record.owner_id])).rows[0] ?? null
    : null;
  return { contact, company, owner, shown: await shownCustom(q, record.custom) };
}
