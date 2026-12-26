import { BadRequestException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { canEditSql, crmLevel, requireCan } from '../common/access.js';
import { UUID } from '../common/list-sql.js';
import { DatabaseService } from '../database/database.service.js';
import { MAX_MERGE } from './merge-fields.js';
import { MergeService, cleanKind } from './merge.service.js';

type Ctx = { tenantId: string; userId: string };
type Kind = 'contact' | 'company';
type Why = 'gstin' | 'phone' | 'email' | 'name';
type Match = { why: Why; key: string; ids: string[] };
const PAGE = 20;
/** People behind one shared number who are compared with each other: an office line can be on hundreds of contacts. */
const PER_KEY = 50;
const MAX_AUTO = 50;

const pair = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** The records that hang together through at least one match, leaving out the pairs somebody said are not the same. */
export function groupMatches(matches: Match[], not: Set<string>): { ids: string[]; why: Why[] }[] {
  const parent = new Map<string, string>();
  const root = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    while (parent.get(x) !== r) { const next = parent.get(x)!; parent.set(x, r); x = next; }
    return r;
  };
  const reasons: [string, Why][] = [];
  for (const m of matches) {
    const ids = m.ids.slice(0, PER_KEY);
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        if (not.has(pair(ids[i], ids[j]))) continue;
        for (const x of [ids[i], ids[j]]) if (!parent.has(x)) parent.set(x, x);
        parent.set(root(ids[i]), root(ids[j]));
        reasons.push([ids[i], m.why]);
      }
    }
  }
  const groups = new Map<string, { ids: string[]; why: Set<Why> }>();
  for (const x of parent.keys()) {
    const g = groups.get(root(x)) ?? { ids: [], why: new Set<Why>() };
    g.ids.push(x);
    groups.set(root(x), g);
  }
  for (const [x, why] of reasons) groups.get(root(x))!.why.add(why);
  const order: Why[] = ['gstin', 'phone', 'email', 'name'];
  return [...groups.values()]
    .map((g) => ({ ids: g.ids.sort(), why: order.filter((w) => g.why.has(w)) }))
    .sort((a, b) => order.indexOf(a.why[0]) - order.indexOf(b.why[0]) || b.ids.length - a.ids.length || (a.ids[0] < b.ids[0] ? -1 : 1));
}

/**
 * Finds contacts and companies that look the same (CRM-01, CRM-22): one phone or email, one GSTIN, or one name. Only records the person may
 * see are compared. When the company switched it on, records that are the same in everything are merged on the way.
 */
@Injectable()
export class DuplicateScanService {
  constructor(private db: DatabaseService, private merges: MergeService) {}

  private kind(v: unknown): Kind {
    const k = cleanKind(v);
    if (k === 'deal') throw new NotFoundException('Not found');
    return k;
  }

  private async matches(ctx: Ctx, kind: Kind, by: Why[]): Promise<Match[]> {
    const table = kind === 'contact' ? 'contacts' : 'companies';
    const out: Match[] = [];
    const add = (why: Why, rows: any[]) => { for (const r of rows) out.push({ why, key: r.key as string, ids: r.ids as string[] }); };
    const agg = `(array_agg(c.id::text ORDER BY c.created_at, c.id))[1:${PER_KEY}]`;
    for (const why of ['phone', 'email'] as const) {
      if (by.includes(why)) add(why, (await this.db.query(`SELECT k.key, ${agg} AS ids FROM ${kind}_point_keys k JOIN ${table} c ON c.id = k.${kind}_id WHERE k.kind = $1 GROUP BY k.key HAVING count(DISTINCT c.id) > 1`, [why], ctx)).rows);
    }
    if (kind === 'company' && by.includes('gstin')) add('gstin', (await this.db.query(`SELECT c.gstin AS key, ${agg} AS ids FROM companies c WHERE c.gstin IS NOT NULL GROUP BY c.gstin HAVING count(*) > 1`, [], ctx)).rows);
    if (by.includes('name')) {
      // A first name alone says too little: half a market is called Ravi.
      const name = kind === 'contact' ? `lower(regexp_replace(trim(c.first_name || ' ' || COALESCE(c.last_name, '')), '\\s+', ' ', 'g'))` : `lower(regexp_replace(trim(c.name), '\\s+', ' ', 'g'))`;
      add('name', (await this.db.query(`SELECT ${name} AS key, ${agg} AS ids FROM ${table} c ${kind === 'contact' ? `WHERE ${name} LIKE '% %'` : ''} GROUP BY 1 HAVING count(*) > 1`, [], ctx)).rows);
    }
    return out;
  }

  private async excluded(ctx: Ctx, kind: Kind): Promise<Set<string>> {
    return new Set((await this.db.query(`SELECT a_id, b_id FROM crm_not_duplicates WHERE kind = $1`, [kind], ctx)).rows.map((r) => pair(r.a_id as string, r.b_id as string)));
  }

  async scan(ctx: Ctx, kindRaw: unknown, body: { by?: unknown; skip?: unknown }) {
    const kind = this.kind(kindRaw);
    const all: Why[] = kind === 'company' ? ['gstin', 'phone', 'email', 'name'] : ['phone', 'email', 'name'];
    const by = body?.by === undefined ? all : all.filter((w) => Array.isArray(body.by) && body.by.includes(w));
    if (!by.length) throw new BadRequestException('Choose what to compare');
    const skip = Math.max(0, Number(body?.skip) || 0);
    await requireCan(this.db, ctx, kind, 'read');
    const auto = (await this.db.query(`SELECT auto_merge_duplicates AS on FROM crm_settings`, [], ctx)).rows[0]?.on === true;
    const merged = auto && skip === 0 ? await this.mergeExact(ctx, kind) : 0;

    const groups = groupMatches(await this.matches(ctx, kind, by), await this.excluded(ctx, kind));
    const page = groups.slice(skip, skip + PAGE);
    const shown = page.map((g) => g.ids.slice(0, MAX_MERGE));
    const cols = kind === 'contact' ? `trim(c.first_name || COALESCE(' ' || c.last_name, '')) AS name, NULL::text AS gstin, (SELECT o.name FROM companies o WHERE o.id = c.company_id) AS company` : `c.name, c.gstin, NULL::text AS company`;
    const table = kind === 'contact' ? 'contacts' : 'companies';
    const rows = shown.length
      ? (await this.db.query(
          `SELECT c.id, ${cols}, c.phone, c.email, c.owner_id, m.name AS owner, c.created_at, ${canEditSql(table, 'c')} AS can_edit FROM ${table} c
             LEFT JOIN (SELECT id, COALESCE(full_name, email) AS name FROM tenant_members()) m ON m.id = c.owner_id WHERE c.id = ANY($1::uuid[]) ORDER BY c.created_at, c.id`, [shown.flat()], ctx)).rows
      : [];
    return {
      total: groups.length, page_size: PAGE, auto_merge: auto, merged,
      groups: page.map((g, i) => ({ why: g.why, count: g.ids.length, records: rows.filter((r) => shown[i].includes(r.id as string)) })),
    };
  }

  /** Records with the same number, address or GSTIN, the same name, the same owner, and nothing that differs, phones and emails included. The oldest one is kept. */
  private async mergeExact(ctx: Ctx, kind: Kind): Promise<number> {
    if ((await crmLevel(this.db, ctx, kind, 'edit')) === 'none' || (await crmLevel(this.db, ctx, kind, 'delete')) === 'none') return 0;
    const not = await this.excluded(ctx, kind);
    // A group with two records somebody said are different stays for people, also when a third one looks like both.
    const groups = groupMatches(await this.matches(ctx, kind, ['gstin', 'phone', 'email']), not)
      .filter((g) => g.ids.length <= MAX_MERGE && !g.ids.some((a, i) => g.ids.slice(i + 1).some((b) => not.has(pair(a, b)))));
    if (!groups.length) return 0;
    const table = kind === 'contact' ? 'contacts' : 'companies';
    const name = kind === 'contact' ? `lower(trim(first_name || ' ' || COALESCE(last_name, '')))` : 'lower(trim(name))';
    const rows = new Map((await this.db.query(`SELECT id, ${name} AS name, owner_id, created_at FROM ${table} WHERE id = ANY($1::uuid[])`, [groups.flatMap((g) => g.ids)], ctx)).rows.map((r) => [r.id as string, r]));
    let merged = 0;
    let tried = 0;
    for (const g of groups) {
      const list = g.ids.map((id) => rows.get(id)).filter((r) => !!r).sort((a, b) => a.created_at - b.created_at || (a.id < b.id ? -1 : 1));
      if (list.length < 2 || !list[0].owner_id || list.some((r) => r.owner_id !== list[0].owner_id || r.name !== list[0].name)) continue;
      if (++tried > MAX_AUTO) break;
      try {
        merged += (await this.merges.merge(ctx, kind, { keep_id: list[0].id, ids: list.map((r) => r.id) }, true)).merged;
      } catch (err) {
        // They differ in something, or the person may not delete one: they stay on the list for somebody to look at.
        if (!(err instanceof HttpException) && (err as { code?: string })?.code !== '42501') throw err;
      }
    }
    return merged;
  }

  /** "Not a duplicate": these records are not shown as the same again. */
  async notDuplicates(ctx: Ctx, kindRaw: unknown, body: { ids?: unknown }) {
    const kind = this.kind(kindRaw);
    const ids = [...new Set(Array.isArray(body?.ids) ? (body.ids as string[]) : [])].sort();
    if (ids.length < 2 || ids.length > MAX_MERGE || ids.some((x) => typeof x !== 'string' || !UUID.test(x))) throw new BadRequestException(`Choose 2 to ${MAX_MERGE} records`);
    await requireCan(this.db, ctx, kind, 'edit');
    return this.db.transaction(async (client) => {
      const seen = (await client.query(`SELECT id FROM ${kind === 'contact' ? 'contacts' : 'companies'} WHERE id = ANY($1::uuid[])`, [ids])).rows.length;
      if (seen !== ids.length) throw new NotFoundException('One of these records was not found');
      await client.query(
        `INSERT INTO crm_not_duplicates (tenant_id, kind, a_id, b_id, created_by)
         SELECT $1, $2, a.id, b.id, $4 FROM unnest($3::uuid[]) a(id) JOIN unnest($3::uuid[]) b(id) ON a.id < b.id ON CONFLICT DO NOTHING`, [ctx.tenantId, kind, ids, ctx.userId]);
      return { saved: true };
    }, ctx);
  }
}
