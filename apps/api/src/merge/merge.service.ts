import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { lockInScope, requireCan, withCompanyWide } from '../common/access.js';
import { GST_STATES } from '../common/gst.js';
import { formatMoney } from '../common/money.js';
import { UUID } from '../common/list-sql.js';
import { moveToBin } from '../common/recycle.js';
import { CustomFieldsService, canSee } from '../custom-fields/custom-fields.service.js';
import { DatabaseService } from '../database/database.service.js';
import { refreshTotals } from '../record-products/record-products.service.js';
import { KINDS, MAX_MERGE, MERGE_FIELDS, TABLES, isBlank, pointsDiffer, resolveMerge, type MergeKind } from './merge-fields.js';

type Ctx = { tenantId: string; userId: string };
type Row = Record<string, any>;
type Q = { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> };
const MANY: Record<MergeKind, string> = { contact: 'contacts', company: 'companies', deal: 'deals' };
const MAX_LINES = 100;

export function cleanKind(v: unknown): MergeKind {
  if (!KINDS.includes(v as MergeKind)) throw new NotFoundException('Not found');
  return v as MergeKind;
}
export const nameOf = (kind: MergeKind, r: Row): string => (kind === 'contact' ? `${r.first_name as string} ${(r.last_name as string | null) ?? ''}`.trim() : (r.name as string));

/**
 * Merging contacts, companies and deals (CRM-01, CRM-22), after Bitrix24: 2 to 20 records of one kind become one. The person picks the
 * record that is kept and, where the records differ, whose value it takes. Everything linked to the others moves to it (crm_merge_links,
 * 212), and the others go to the recycle bin with their own fields. It takes the right to edit and to delete every one of them.
 */
@Injectable()
export class MergeService {
  private cf: CustomFieldsService;
  constructor(private db: DatabaseService, cf?: CustomFieldsService) {
    this.cf = cf ?? new CustomFieldsService(db);
  }

  private ids(body: { ids?: unknown }): string[] {
    const ids = [...new Set(Array.isArray(body?.ids) ? body.ids : [])];
    if (ids.some((x) => typeof x !== 'string' || !UUID.test(x))) throw new BadRequestException('Choose the records to merge');
    if (ids.length < 2) throw new BadRequestException('Choose at least two records to merge');
    if (ids.length > MAX_MERGE) throw new BadRequestException(`Merge at most ${MAX_MERGE} records at a time`);
    return ids as string[];
  }

  private async allowed(ctx: Ctx, kind: MergeKind) {
    const no = `You do not have permission to merge ${MANY[kind]}: it takes the right to edit and to delete them`;
    await requireCan(this.db, ctx, kind, 'edit', no);
    await requireCan(this.db, ctx, kind, 'delete', no);
  }

  /** The records under the person's own scope, locked for the change; all of them or none. */
  private async locked(client: Q, kind: MergeKind, ids: string[]): Promise<Row[]> {
    if ((await lockInScope(client, TABLES[kind], ids)).length !== ids.length) throw new NotFoundException(`One of these ${MANY[kind]} was not found, or your role does not let you change it`);
    return (await client.query(`SELECT * FROM ${TABLES[kind]} WHERE id = ANY($1::uuid[]) ORDER BY array_position($1::uuid[], id)`, [ids])).rows;
  }

  /** The records side by side: where they differ, what is linked to each, and what stands in the way. Nothing is changed. */
  async preview(ctx: Ctx, kindRaw: unknown, body: { ids?: unknown }) {
    const kind = cleanKind(kindRaw);
    const ids = this.ids(body);
    await this.allowed(ctx, kind);
    return this.db.transaction(async (client) => {
      const rows = await this.locked(client, kind, ids);
      const defs = (await this.cf.defs(ctx.tenantId, kind, client)).filter((d) => canSee(d, ctx.userId));
      const list = async (sql: string, col: string) => new Map<string, string>((await client.query(sql, [[...new Set(rows.map((r) => r[col] as string | null).filter(Boolean))]])).rows.map((r) => [r.id as string, r.name as string]));
      const owners = await list(`SELECT id, COALESCE(full_name, email) AS name FROM tenant_members() WHERE id = ANY($1::uuid[])`, 'owner_id');
      const companies = kind === 'company' ? new Map<string, string>() : await list(`SELECT id, name FROM companies WHERE id = ANY($1::uuid[])`, 'company_id');
      const contacts = kind === 'deal' ? await list(`SELECT id, trim(first_name || COALESCE(' ' || last_name, '')) AS name FROM contacts WHERE id = ANY($1::uuid[])`, 'contact_id') : new Map<string, string>();
      const decimals = new Map<string, number>((await client.query(`SELECT code, decimals FROM crm_currencies`)).rows.map((r) => [r.code as string, Number(r.decimals)]));
      const legal = kind === 'deal' ? new Map<string, string>() : await list(`SELECT id, crm_details_text(detail_template_id, details, true) AS name FROM ${TABLES[kind]} WHERE id = ANY($1::uuid[])`, 'id');
      const templates = kind === 'deal' ? new Map<string, string>() : await list(`SELECT id, name FROM detail_templates WHERE id = ANY($1::uuid[])`, 'detail_template_id');
      const text = (key: string, r: Row): string => {
        if (key === 'name') return nameOf(kind, r);
        if (key === 'details') return [templates.get(r.detail_template_id as string), legal.get(r.id as string)?.replaceAll('\n', ', ')].filter(Boolean).join(' · ');
        if (key === 'owner_id') return owners.get(r.owner_id as string) ?? 'Somebody who left';
        if (key === 'company_id') return companies.get(r.company_id as string) ?? 'A company you cannot see';
        if (key === 'contact_id') return contacts.get(r.contact_id as string) ?? 'A contact you cannot see';
        if (key === 'value') return r.currency === 'INR' ? formatMoney(Number(r.value)) : `${r.currency as string} ${(Number(r.value) / 10 ** (decimals.get(r.currency as string) ?? 2)).toLocaleString('en-IN')}`;
        if (key === 'state_code') return GST_STATES[r.state_code as string] ?? String(r.state_code);
        if (key === 'expected_close_date') return String(r.close_day ?? r.expected_close_date);
        return String(r[key]);
      };
      if (kind === 'deal') for (const d of (await client.query(`SELECT id, to_char(expected_close_date, 'DD Mon YYYY') AS day FROM deals WHERE id = ANY($1::uuid[])`, [ids])).rows) rows.find((r) => r.id === d.id)!.close_day = d.day;
      const plain = MERGE_FIELDS[kind].map((f) => ({ key: f.key, label: f.label, custom: false, values: Object.fromEntries(rows.filter((r) => !isBlank(f, r)).map((r) => [r.id as string, text(f.key, r) as unknown])) }));
      const own = defs.map((d) => ({ key: d.code, label: d.label, custom: true, values: Object.fromEntries(rows.filter((r) => !isBlank({ key: '', label: '', columns: [d.code] }, r.custom ?? {})).map((r) => [r.id as string, r.custom[d.code] as unknown])) }));
      const r = resolveMerge(kind, rows[0], rows.slice(1));
      const count = await this.counts(client, kind, ids);
      return {
        records: rows.map((x) => ({ id: x.id as string, name: nameOf(kind, x), created_at: x.created_at as Date, owner: x.owner_id ? text('owner_id', x) : null, ...(count.get(x.id as string) ?? {}), ...(kind === 'deal' ? { products: Number(x.products_count) } : {}) })),
        // Only what differs needs a choice.
        fields: [...plain, ...own].filter((f) => r.differ.includes(f.key)),
        phones: r.phones.map((p) => p.value), emails: r.emails.map((p) => p.value), left_out: r.left_out,
      };
    }, ctx);
  }

  /** How much is linked to each record, so that the person can keep the one that is used most. Only what they may see is counted. */
  private async counts(client: Q, kind: MergeKind, ids: string[]) {
    const col = `${kind}_id`;
    const parts = [
      ...(kind === 'deal' ? [] : [`SELECT 'deals' AS what, ${col} AS id FROM deals WHERE ${col} = ANY($1::uuid[])`]),
      ...(kind === 'company' ? [`SELECT 'people', company_id FROM contacts WHERE company_id = ANY($1::uuid[])`] : [`SELECT 'documents', ${col} FROM invoices WHERE ${col} = ANY($1::uuid[])`]),
      `SELECT 'activities', ${col} FROM crm_activities WHERE ${col} = ANY($1::uuid[])`,
      `SELECT 'tasks', related_id FROM tasks WHERE related_type = '${kind}' AND related_id = ANY($1::uuid[])`,
    ];
    const out = new Map<string, { links: Record<string, number> }>();
    for (const r of (await client.query(`SELECT what, id, count(*)::int AS n FROM (${parts.join(' UNION ALL ')}) x(what, id) GROUP BY 1, 2`, [ids])).rows) {
      const e = out.get(r.id as string) ?? { links: {} };
      e.links[r.what as string] = r.n as number;
      out.set(r.id as string, e);
    }
    return out;
  }

  /** `automatic` is the merge of exact duplicates a company switched on: it goes through only when nothing differs. The server alone passes it. */
  async merge(ctx: Ctx, kindRaw: unknown, body: { keep_id?: unknown; ids?: unknown; fields?: unknown; products?: unknown }, automatic = false) {
    const kind = cleanKind(kindRaw);
    const ids = this.ids(body);
    const keepId = body.keep_id as string;
    if (!ids.includes(keepId)) throw new BadRequestException('Choose which of the records to keep');
    const picks = (body.fields && typeof body.fields === 'object' ? body.fields : {}) as Record<string, string>;
    if (body.products !== undefined && body.products !== 'keep' && body.products !== 'all') throw new BadRequestException('products must be keep or all');
    const allProducts = kind === 'deal' && body.products === 'all';
    await this.allowed(ctx, kind);

    return this.db.transaction(async (client) => {
      const rows = await this.locked(client, kind, ids);
      const keep = rows.find((r) => r.id === keepId)!;
      const others = rows.filter((r) => r.id !== keepId);
      const otherIds = others.map((r) => r.id as string);
      const defs = await this.cf.defs(ctx.tenantId, kind, client);
      const known = new Set([...MERGE_FIELDS[kind].map((f) => f.key), ...defs.filter((d) => canSee(d, ctx.userId)).map((d) => d.code)]);
      for (const [k, id] of Object.entries(picks)) if (!known.has(k) || !ids.includes(id)) throw new BadRequestException(`“${k}” cannot be chosen`);
      const r = resolveMerge(kind, keep, others, picks, (code) => {
        const d = defs.find((x) => x.code === code);
        return d && !d.visible_to ? d.label : null;
      });
      if (automatic && (r.differ.length || pointsDiffer(rows))) throw new BadRequestException('These records are not exactly the same');
      if (kind === 'deal') this.money(keep, others, r, picks, allProducts);

      const sets = Object.entries(r.set);
      if (sets.length) {
        await client.query(`SELECT set_config('app.skip_history', 'on', true)`);
        // The kept record may take an owner from another one, so this runs company-wide; it was locked above under the person's own scope.
        await withCompanyWide(client, () => client.query(
          `UPDATE ${TABLES[kind]} SET ${sets.map(([k], i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1`,
          [keepId, ...sets.map(([, v]) => (v !== null && typeof v === 'object' && !(v instanceof Date) ? JSON.stringify(v) : v))]
        ));
        await client.query(`SELECT set_config('app.skip_history', '', true)`);
      }
      if (allProducts) {
        await withCompanyWide(client, () => client.query(
          `UPDATE record_products r SET deal_id = $1, position = x.pos FROM (
             SELECT id, (SELECT COALESCE(max(position) + 1, 0) FROM record_products WHERE deal_id = $1) + row_number() OVER (ORDER BY array_position($2::uuid[], deal_id), position, created_at) - 1 AS pos
               FROM record_products WHERE deal_id = ANY($2::uuid[])) x WHERE x.id = r.id`, [keepId, otherIds]));
        await refreshTotals(client as never, 'deals', keepId, ctx);
      }
      // Records that only move to the kept one start no rules or workflows (213).
      await client.query(`SELECT set_config('app.moving_links', 'on', true)`);
      await client.query(`SELECT crm_merge_links($1, $2, $3::uuid[])`, [kind, keepId, otherIds]);
      await client.query(`SELECT set_config('app.moving_links', '', true)`);

      // As the person: the database refuses a record their role may not delete, and with it the whole merge.
      const binned = await moveToBin(client, TABLES[kind], otherIds, ctx.userId);
      if (binned.length !== otherIds.length) throw new ForbiddenException(`Your role does not let you delete one of these ${MANY[kind]}, so they cannot be merged`);
      if (allProducts) for (const id of otherIds) await withCompanyWide(client, () => client.query(`UPDATE deals SET products_count = 0, products_total_in_paise = 0 WHERE id = $1`, [id]));

      const names = others.map((x) => `“${nameOf(kind, x)}”`).join(', ');
      const body2 = [
        `Merged ${names} into this ${kind}${automatic ? ' automatically, because they were exactly the same' : ''}.`,
        r.taken.length ? `Taken over: ${r.taken.join(', ')}.` : '',
        r.left_out.length ? `Did not fit (10 phones and 10 emails at most): ${r.left_out.join(', ')}.` : '',
      ].filter(Boolean).join(' ').slice(0, 5000);
      await this.tell(client, ctx, kind, [keepId], body2);
      await this.tell(client, ctx, kind, otherIds, `Merged into “${nameOf(kind, { ...keep, ...r.set })}”. What was linked to it moved there.`.slice(0, 5000));
      return { kept: keepId, merged: otherIds.length, name: nameOf(kind, { ...keep, ...r.set }), left_out: r.left_out };
    }, ctx);
  }

  /** Amounts in two currencies cannot be one deal's (CRM-42). Sets the currency the kept deal ends with. */
  private money(keep: Row, others: Row[], r: ReturnType<typeof resolveMerge>, picks: Record<string, string>, allProducts: boolean) {
    delete r.set.currency;
    const from = [keep, ...others].find((x) => x.id === r.value_from);
    // An amount that only sums up products goes with the products, unless somebody chose it.
    const follows = !!from && from !== keep && !picks.value && allProducts && from.value_manual !== true;
    if (follows) delete r.set.value;
    const lines = [keep, ...(allProducts ? others : [])].filter((x) => Number(x.products_count) > 0);
    if (lines.reduce((n, x) => n + Number(x.products_count), 0) > MAX_LINES) throw new BadRequestException(`Together these deals have more than ${MAX_LINES} product lines, the most one deal can have`);
    const currencies = new Set([...lines.map((x) => x.currency as string), ...(from && !follows ? [from.currency as string] : [])]);
    if (currencies.size > 1) throw new BadRequestException('These deals have amounts in different currencies. Change them to one currency, or keep the amount and products of one deal.');
    const [currency] = currencies;
    if (currency && currency !== keep.currency) r.set.currency = currency;
  }

  private async tell(client: Q, ctx: Ctx, kind: MergeKind, ids: string[], body: string) {
    await withCompanyWide(client, () => kind === 'deal'
      ? client.query(`INSERT INTO deal_activities (tenant_id, deal_id, activity_type, user_id, body) SELECT $1, x, 'activity', $3, $4 FROM unnest($2::uuid[]) x`, [ctx.tenantId, ids, ctx.userId, body])
      : client.query(`INSERT INTO crm_history (tenant_id, ${kind}_id, kind, user_id, body) SELECT $1, x, 'activity', $3, $4 FROM unnest($2::uuid[]) x`, [ctx.tenantId, ids, ctx.userId, body]));
  }
}
