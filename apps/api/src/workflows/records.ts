import type { AutoEntity } from '../automation/catalogue.js';
import { shownCustom } from '../automation/custom.js';
import { loadRecord as loadAutoRecord, related as relatedAuto, type Q } from '../automation/records.js';

/** The record kinds a workflow can run on: the automation engine's four, plus contacts and companies (CRM-46). */
export const WORKFLOW_ENTITIES = ['lead', 'deal', 'quote', 'invoice', 'contact', 'company'] as const;
export type WorkflowEntity = (typeof WORKFLOW_ENTITIES)[number];
export const isWorkflowEntity = (e: unknown): e is WorkflowEntity => (WORKFLOW_ENTITIES as readonly unknown[]).includes(e);
export const isAutoEntity = (e: WorkflowEntity): e is Exclude<AutoEntity, 'item'> => e === 'lead' || e === 'deal' || e === 'quote' || e === 'invoice';

export const RECORD_TABLE = { lead: 'leads', deal: 'deals', contact: 'contacts', company: 'companies', quote: 'invoices', invoice: 'invoices' } as const;
/** Each kind in the plural, for messages. */
export const MANY: Record<WorkflowEntity, string> = { lead: 'leads', deal: 'deals', contact: 'contacts', company: 'companies', quote: 'quotes', invoice: 'invoices' };

export const LINK = (entity: WorkflowEntity, id: string): string =>
  entity === 'lead' ? `/leads?open=${id}`
  : entity === 'deal' ? `/deals/${id}`
  : entity === 'contact' ? `/contacts?open=${id}`
  : entity === 'company' ? `/contacts?company=${id}`
  : `/invoices?open=${id}`;

/** The record as the current session may see it (null when it cannot, or it is in the recycle bin). */
export async function loadRecord(q: Q, entity: WorkflowEntity, id: string): Promise<Record<string, any> | null> {
  if (isAutoEntity(entity)) return loadAutoRecord(q, entity, id);
  return (await q.query(`SELECT * FROM ${RECORD_TABLE[entity]} WHERE id = $1 AND deleted_at IS NULL`, [id])).rows[0] ?? null;
}

/** The people a record is linked to, for {{contact.*}}, {{company.*}} and {{owner.*}}. */
export async function related(q: Q, entity: WorkflowEntity, record: Record<string, any>) {
  if (isAutoEntity(entity)) return relatedAuto(q, record);
  const shown = await shownCustom(q, record.custom);
  const owner = record.owner_id ? (await q.query(`SELECT id, COALESCE(full_name, email) AS name, email FROM tenant_members() WHERE id = $1`, [record.owner_id])).rows[0] ?? null : null;
  if (entity === 'company') return { contact: null, company: record, owner, shown };
  const company = record.company_id ? (await q.query(`SELECT * FROM companies WHERE id = $1`, [record.company_id])).rows[0] ?? null : null;
  return { contact: record, company, owner, shown };
}
