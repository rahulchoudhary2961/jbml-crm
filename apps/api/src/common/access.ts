import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { DatabaseService } from '../database/database.service.js';
import { requestWho } from './request-context.js';

/** Kinds of record a role can be set for (ADM-05), and what a role can allow on each. */
export const ENTITIES = ['lead', 'deal', 'contact', 'company', 'quote', 'invoice'] as const;
export const ACTIONS = ['read', 'add', 'edit', 'delete', 'export', 'import'] as const;
export const LEVELS = ['none', 'own', 'shared', 'all'] as const;
export type Entity = (typeof ENTITIES)[number];
export type Action = (typeof ACTIONS)[number];
/**
 * Switches a role has for some kinds of record only (137). One that nobody has set follows another answer: moving to another stage follows
 * "edit", managing automation follows the role's general right, and observers see the record but change it only as their levels say.
 */
export const SWITCHES = ['move', 'automation', 'observer'] as const;
export type Switch = (typeof SWITCHES)[number];
/** Kinds of record with stages, whose levels can differ while a record is in one of them. */
export const STAGED = ['lead', 'deal', 'quote', 'invoice'] as const;
export type Staged = (typeof STAGED)[number];
/** What a role can set for one stage: "move" is out of it, "enter" is into it. */
export const STAGE_ACTIONS = ['read', 'edit', 'delete', 'move', 'enter'] as const;
export type StageAction = (typeof STAGE_ACTIONS)[number];
export const switchesOf = (entity: Entity): Switch[] =>
  SWITCHES.filter((s) => s === 'automation' || (s === 'move' ? (STAGED as readonly string[]).includes(entity) : entity !== 'quote'));
export type Level = (typeof LEVELS)[number];

/** Yes-or-no rights that are not about one kind of record: settings, and seeing stage totals. */
export const RIGHTS = {
  pipelines: 'Create and edit deal pipelines',
  stages: 'Edit stages and their colours',
  fields: 'Add and edit custom fields',
  delete_fields: 'Delete custom fields',
  layout: 'Change the standard form layout',
  own_layout: 'Arrange their own forms',
  automation: 'Manage automation rules',
  crm_settings: 'Change other CRM settings',
  exceptions_view: 'See the exceptions list',
  exceptions: 'Manage exclusions and exceptions',
  sales_plan_view: 'See everyone’s sales plan',
  sales_plan: 'Set the sales plan',
  history: 'See the full change history',
  stage_totals: 'See stage totals',
  purchase_price: "See and set the products' purchase price",
  catalog_view: 'See the product catalogue',
  catalog_create: 'Add products',
  catalog_edit: 'Edit products, sections and photos',
  catalog_delete: 'Delete products',
  catalog_price: 'Change selling prices in the catalogue',
  catalog_import: 'Import products',
  catalog_export: 'Export products',
  catalog_crm_price: 'Set prices on records',
  catalog_discount: 'Give discounts on records',
} as const;
export type Right = keyof typeof RIGHTS;
/** Rights that only show something, and the right to change the same thing: whoever may change it may see it (200). */
export const VIEW_OF: Partial<Record<Right, Right>> = { exceptions_view: 'exceptions', sales_plan_view: 'sales_plan' };
/** The rights about products and prices (210), which the roles page shows together. */
export const CATALOG_RIGHTS = ['catalog_view', 'catalog_create', 'catalog_edit', 'catalog_delete', 'catalog_price', 'catalog_import', 'catalog_export', 'catalog_crm_price', 'catalog_discount'] as const satisfies readonly Right[];

type Who = { tenantId: string; userId?: string };

/**
 * The highest level the person has for an action on a kind of record, anywhere: in general, in one pipeline or at one stage. Good for
 * "may they at all?"; what they may do with one record is decided row by row (canEditSql, and the database's own policies).
 */
export async function crmLevel(db: DatabaseService, who: Who, entity: Entity, action: Action | Switch): Promise<Level> {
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

/** requireRight inside a transaction that is already open, on its own connection. */
export async function requireRightIn(client: { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> }, right: Right, what: string): Promise<void> {
  if ((await client.query('SELECT crm_right($1) AS ok', [right])).rows[0].ok !== true) throw new ForbiddenException(`You do not have permission to ${what}`);
}

/** Whether the person may change the rules, triggers and workflows of a kind of record; for an item, of its record type (137). */
export async function canAutomate(db: DatabaseService, who: Who, entity: Entity | 'item', typeId: string | null = null): Promise<boolean> {
  const r = await db.query('SELECT crm_automation_allowed($1, $2::uuid) AS ok', [entity, entity === 'item' ? typeId : null], { tenantId: who.tenantId, userId: who.userId });
  return r.rows[0].ok === true;
}

export async function requireAutomation(db: DatabaseService, who: Who, entity: Entity | 'item', what: string, typeId: string | null = null): Promise<void> {
  if (!(await canAutomate(db, who, entity, typeId))) throw new ForbiddenException(`You do not have permission to ${what}`);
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

/**
 * Like companyWide, but only for the work inside: afterwards the person's own scope applies again. It is still the person's own change
 * (app.for_person), so moving a record to another stage is judged by their roles (crm_guard_move, 138); companyWide is settings work and is not.
 */
export async function withCompanyWide<T>(client: { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> }, fn: () => Promise<T>): Promise<T> {
  const before = (await client.query(`SELECT current_setting('app.system', true) AS v, current_setting('app.for_person', true) AS p`)).rows[0];
  const system = before?.v ?? '';
  const person = before?.p ?? '';
  const set = (s: string, p: string) => client.query(`SELECT set_config('app.system', $1, true), set_config('app.for_person', $2, true)`, [s, p]);
  await set('on', system === 'on' ? person : 'on');
  let result: T;
  try {
    result = await fn();
  } catch (e) {
    // After a database error the transaction takes no more queries; the reason to report is the first error, not that.
    await set(system, person).catch(() => undefined);
    throw e;
  }
  await set(system, person);
  return result;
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

/**
 * The person's level for one row, as SQL: the rule of the row's stage if a role has one, else of its pipeline or record type, else of its
 * kind of record. Every look-up is a sub-select that does not mention the row, so it runs once per statement, never once per row.
 */
function levelSql(table: EditTable, alias: string, action: 'edit' | 'move'): string {
  const at = (entity: string, key: string) => `CASE WHEN (SELECT crm_stage_levels('${entity}', '${action}')) IS NOT NULL THEN (SELECT crm_stage_levels('${entity}', '${action}')) ->> ${key} END`;
  const base = (entity: Entity) => `(SELECT crm_base_level('${entity}', '${action}'))`;
  const group = (fn: string, col: string) => {
    const has = (level: string) => `${alias}.${col} IN (SELECT l.${col} FROM ${fn}('${action}') l WHERE l.level = '${level}')`;
    return `CASE WHEN ${has('all')} THEN 'all' WHEN ${has('shared')} THEN 'shared' WHEN ${has('own')} THEN 'own' ELSE 'none' END`;
  };
  switch (table) {
    case 'leads':
      return `COALESCE(${at('lead', `${alias}.status`)}, ${base('lead')})`;
    case 'deals':
      return `COALESCE(${at('deal', `crm_deal_stage_key(${alias}.status, ${alias}.stage_id, ${alias}.pipeline_id)`)}, ${group('crm_deal_levels', 'pipeline_id')})`;
    case 'invoices':
      return `COALESCE(${at('document', `${alias}.stage_id::text`)}, CASE WHEN ${alias}.invoice_type = 'quote' THEN ${base('quote')} ELSE ${base('invoice')} END)`;
    case 'crm_items':
      return group('crm_item_levels', 'record_type_id');
    default:
      return base(table === 'contacts' ? 'contact' : 'company');
  }
}
const reachSql = (level: string, alias: string) =>
  `(CASE ${level} WHEN 'all' THEN true WHEN 'shared' THEN (COALESCE(${alias}.owner_id = crm_uid(), false) OR ${alias}.visible_to_all) WHEN 'own' THEN COALESCE(${alias}.owner_id = crm_uid(), false) ELSE false END)`;

/**
 * Whether the person may change this row, as an SQL expression: the same rule as the database's own edit policy (035, 138), so a list can
 * show which cells are editable (CRM-34 inline edit) and the database agrees with it.
 */
export function canEditSql(table: EditTable, alias: string): string {
  const reach = reachSql(levelSql(table, alias, 'edit'), alias);
  // A role can let the people who observe a record change it, whatever its levels say (182).
  const kind = { leads: 'lead', deals: 'deal', contacts: 'contact', companies: 'company', invoices: 'invoice', crm_items: 'item' }[table];
  const may = table === 'crm_items' ? `${alias}.record_type_id IN (SELECT l.record_type_id FROM crm_item_levels('observer') l WHERE l.level = 'all')`
    : `${table === 'invoices' ? `${alias}.invoice_type <> 'quote' AND ` : ''}(SELECT crm_base_level('${kind}', 'observer') = 'all')`;
  const mine = table === 'leads' ? 'SELECT o.lead_id FROM lead_observers o WHERE o.user_id = crm_uid()' : `SELECT o.record_id FROM crm_observers o WHERE o.record_type = '${kind}' AND o.user_id = crm_uid()`;
  return `(${reach} OR CASE WHEN ${may} THEN ${alias}.id IN (${mine}) ELSE false END)`;
}

/**
 * Whether the person may move this row out of the stage it is in, as an SQL expression, to switch a stage control off beforehand. Moving is
 * a change, so it needs the right to edit too. A rule about the stage it would go to is only known when it moves (crm_guard_move, 138).
 */
export function canMoveSql(table: 'leads' | 'deals' | 'invoices' | 'crm_items', alias: string): string {
  return `(${canEditSql(table, alias)} AND ${reachSql(levelSql(table, alias, 'move'), alias)})`;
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
