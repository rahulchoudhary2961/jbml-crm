import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { DatabaseService } from '../database/database.service.js';
import { requestWho } from './request-context.js';

/** Kinds of record a role can be set for (ADM-05), and what a role can allow on each. */
export const ENTITIES = ['lead', 'deal', 'contact', 'company', 'quote', 'invoice'] as const;
export const ACTIONS = ['read', 'add', 'edit', 'delete', 'export', 'import'] as const;
export const LEVELS = ['none', 'own', 'shared', 'all'] as const;
export type Entity = (typeof ENTITIES)[number];
export type Action = (typeof ACTIONS)[number];
export type Level = (typeof LEVELS)[number];

/** Yes-or-no rights that are not about one kind of record: settings, and seeing stage totals. */
export const RIGHTS = {
  pipelines: 'Create and edit deal pipelines',
  stages: 'Edit stages and their colours',
  fields: 'Add and edit custom fields',
  delete_fields: 'Delete custom fields',
  layout: 'Change the standard form layout',
  automation: 'Manage automation rules',
  crm_settings: 'Change other CRM settings',
  exceptions: 'Manage exclusions and exceptions',
  sales_plan: 'Set the sales plan',
  history: 'See the full change history',
  stage_totals: 'See stage totals',
  purchase_price: "See and set the products' purchase price",
} as const;
export type Right = keyof typeof RIGHTS;

type Who = { tenantId: string; userId?: string };

/** What level the person has for an action on a kind of record, by the database's own rule (the same one row security uses). */
export async function crmLevel(db: DatabaseService, who: Who, entity: Entity, action: Action): Promise<Level> {
  const r = await db.query('SELECT crm_level($1, $2) AS level', [entity, action], { tenantId: who.tenantId, userId: who.userId });
  return r.rows[0].level as Level;
}

/** Refuses an action the person's roles do not allow at all. Narrower rules (own records only) are applied row by row. */
export async function requireCan(db: DatabaseService, who: Who, entity: Entity, action: Action, what?: string): Promise<Level> {
  const level = await crmLevel(db, who, entity, action);
  if (level === 'none') throw new ForbiddenException(what ?? `You do not have permission to ${action} ${entity === 'quote' ? 'quotes' : entity === 'company' ? 'companies' : `${entity}s`}`);
  return level;
}

/** Whether the person has a yes-or-no right (settings and the like). Owner and admins have them all. */
export async function hasRight(db: DatabaseService, who: Who, right: Right): Promise<boolean> {
  const r = await db.query('SELECT crm_right($1) AS ok', [right], { tenantId: who.tenantId, userId: who.userId });
  return r.rows[0].ok === true;
}

export async function requireRight(db: DatabaseService, who: Who, right: Right, what: string): Promise<void> {
  if (!(await hasRight(db, who, right))) throw new ForbiddenException(`You do not have permission to ${what}`);
}

/**
 * Runs work that belongs to the system, not to the person who started it: the assignment engine, number sequences,
 * duplicate checks across the whole company. Inside it, the database sees every record in the company. Callers check
 * the person's right to start the work first.
 */
export function asSystem<T>(fn: () => Promise<T>): Promise<T> {
  return requestWho.exit(fn);
}

/**
 * For work that must see every record in the company whoever asked, inside one transaction: the next quote number,
 * moving records off a stage that is being removed, renaming a dropdown value everywhere. Without it, a person who
 * can only see their own records would get numbers that collide with other people's.
 */
export async function companyWide(client: { query: (sql: string) => Promise<unknown> }): Promise<void> {
  await client.query(`SELECT set_config('app.system', 'on', true)`);
}

/** Like companyWide, but only for the work inside: afterwards the person's own scope applies again. */
export async function withCompanyWide<T>(client: { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> }, fn: () => Promise<T>): Promise<T> {
  const before = (await client.query(`SELECT current_setting('app.system', true) AS v`)).rows[0]?.v ?? '';
  await client.query(`SELECT set_config('app.system', 'on', true)`);
  try {
    return await fn();
  } finally {
    await client.query(`SELECT set_config('app.system', $1, true)`, [before]);
  }
}

/**
 * Locks records for a change under the person's own scope: only records they may see and edit come back. A change that
 * can move a record out of their reach (giving it to a colleague, hiding it) is then run company-wide on exactly these
 * ids, because the database refuses a row the person could no longer see afterwards.
 */
export async function lockInScope(client: { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> }, table: 'leads' | 'deals' | 'contacts' | 'companies' | 'invoices' | 'crm_items', ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const r = await client.query(`SELECT id FROM ${table} WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`, [ids]);
  return r.rows.map((x) => x.id as string);
}

type EditTable = 'leads' | 'deals' | 'contacts' | 'companies' | 'invoices' | 'crm_items';
const EDIT_ENTITY: Record<Exclude<EditTable, 'invoices' | 'crm_items'>, Entity> = { leads: 'lead', deals: 'deal', contacts: 'contact', companies: 'company' };

/**
 * Whether the person may change this row, as an SQL expression: the same rule as the database's own edit policy (035_crm_roles),
 * so a list can show which cells are editable (CRM-34 inline edit) and the database agrees with it.
 */
export function canEditSql(table: EditTable, alias: string): string {
  // Deals: the level is the one of the deal's own pipeline (CRM-36), looked up once per statement.
  if (table === 'deals') {
    const at = (level: string) => `${alias}.pipeline_id IN (SELECT l.pipeline_id FROM crm_deal_levels('edit') l WHERE l.level = '${level}')`;
    return `(CASE WHEN ${at('all')} THEN true WHEN ${at('shared')} THEN (${alias}.owner_id = crm_uid() OR ${alias}.visible_to_all) WHEN ${at('own')} THEN COALESCE(${alias}.owner_id = crm_uid(), false) ELSE false END)`;
  }
  // Items of a custom record type (CRM-47): the level of the item's own type, looked up once per statement.
  if (table === 'crm_items') {
    const at = (level: string) => `${alias}.record_type_id IN (SELECT l.record_type_id FROM crm_item_levels('edit') l WHERE l.level = '${level}')`;
    return `(CASE WHEN ${at('all')} THEN true WHEN ${at('shared')} THEN (${alias}.owner_id = crm_uid() OR ${alias}.visible_to_all) WHEN ${at('own')} THEN COALESCE(${alias}.owner_id = crm_uid(), false) ELSE false END)`;
  }
  const lvl =
    table === 'invoices'
      ? `(CASE WHEN ${alias}.invoice_type = 'quote' THEN (SELECT crm_level('quote', 'edit')) ELSE (SELECT crm_level('invoice', 'edit')) END)`
      : `(SELECT crm_level('${EDIT_ENTITY[table]}', 'edit'))`;
  return `(CASE ${lvl} WHEN 'all' THEN true WHEN 'shared' THEN (${alias}.owner_id = crm_uid() OR ${alias}.visible_to_all) WHEN 'own' THEN COALESCE(${alias}.owner_id = crm_uid(), false) ELSE false END)`;
}

/**
 * Explains why a change found no row: the record is out of the person's reach ("not found"), or they can see it but their role
 * does not let them change it (403 with a reason), which an inline edit shows next to the cell.
 */
export async function refuseEdit(q: { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> }, table: EditTable, id: string, what: string): Promise<never> {
  if ((await q.query(`SELECT 1 FROM ${table} WHERE id = $1`, [id])).rows.length) throw new ForbiddenException(`You can see this ${what} but your role does not let you change it.`);
  throw new NotFoundException(`${what[0].toUpperCase()}${what.slice(1)} not found`);
}

/**
 * Refuses adding a deal to a pipeline the person's roles do not allow it in (CRM-36). The row policy also says no, but deals are written
 * company-wide (the person may hand the new deal to someone else), so the check is made here, as the person, before that.
 */
export async function requirePipelineAdd(db: DatabaseService, who: Who, pipelineId: string): Promise<void> {
  const r = await db.query(`SELECT l.level FROM crm_deal_levels('add') l WHERE l.pipeline_id = $1`, [pipelineId], { tenantId: who.tenantId, userId: who.userId });
  if (!r.rows[0] || r.rows[0].level === 'none') throw new ForbiddenException('Your role does not let you add deals to this pipeline');
}
