import type { AutoEntity } from '../automation/catalogue.js';
import { shownCustom } from '../automation/custom.js';
import { loadRecord as loadAutoRecord, related as relatedAuto, type Q } from '../automation/records.js';

/** The record kinds a workflow can run on: the automation engine's four, plus contacts and companies (CRM-46). */
export const WORKFLOW_ENTITIES = ['lead', 'deal', 'quote', 'invoice', 'contact', 'company'] as const;
export type WorkflowEntity = (typeof WORKFLOW_ENTITIES)[number];
export const isAutoEntity = (e: WorkflowEntity): e is Exclude<AutoEntity, 'item'> => e === 'lead' || e === 'deal' || e === 'quote' || e === 'invoice';

export const LINK = (entity: WorkflowEntity, id: string): string =>
  entity === 'lead' ? `/leads?open=${id}`
  : entity === 'deal' ? `/deals/${id}`
  : entity === 'contact' ? `/contacts?open=${id}`
  : entity === 'company' ? `/contacts?company=${id}`
  : `/invoices?open=${id}`;

/** The record as the current session may see it (null when it cannot, or it was deleted). */
export async function loadRecord(q: Q, entity: WorkflowEntity, id: string): Promise<Record<string, any> | null> {
  if (isAutoEntity(entity)) return loadAutoRecord(q, entity, id);
  if (entity === 'contact') return (await q.query(`SELECT * FROM contacts WHERE id = $1`, [id])).rows[0] ?? null;
  return (await q.query(`SELECT * FROM companies WHERE id = $1`, [id])).rows[0] ?? null;
}

/** The people a record is linked to, for {{contact.*}}, {{company.*}} and {{owner.*}} (contacts/companies have no owner of their own). */
export async function related(q: Q, entity: WorkflowEntity, record: Record<string, any>) {
  if (isAutoEntity(entity)) return relatedAuto(q, record);
  const shown = await shownCustom(q, record.custom);
  if (entity === 'contact') {
    const company = record.company_id ? (await q.query(`SELECT * FROM companies WHERE id = $1`, [record.company_id])).rows[0] ?? null : null;
    return { contact: record, company, owner: null, shown };
  }
  return { contact: null, company: record, owner: null, shown };
}
