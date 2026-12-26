import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import type { PoolClient } from 'pg';
import type { DatabaseService } from '../database/database.service.js';
import { lockInScope } from '../common/access.js';
import { UUID } from '../common/list-sql.js';
import { NotificationsService } from './notifications.service.js';

type Ctx = { tenantId: string; userId: string };
type Observer = { user_id: string; name: string };

/**
 * Who follows a record, and the chat about it (CRM-25, COL-03, migration 182): leads, deals, contacts, companies, invoices and the
 * company's own record types. Quotes have neither. Observers may open the record; only someone who may change it chooses them, and the
 * chat follows the list (database triggers, so every bulk action, rule and merge does it too).
 */
const KINDS = {
  lead: { table: 'leads', what: 'lead', many: 'leads', name: 'name', link: (id: string) => `/leads?open=${id}`, list: '/leads' },
  deal: { table: 'deals', what: 'deal', many: 'deals', name: 'name', link: (id: string) => `/deals/${id}`, list: '/deals' },
  contact: { table: 'contacts', what: 'contact', many: 'contacts', name: `first_name || COALESCE(' ' || last_name, '')`, link: (id: string) => `/contacts?open=${id}`, list: '/contacts' },
  company: { table: 'companies', what: 'company', many: 'companies', name: 'name', link: (id: string) => `/contacts?company=${id}`, list: '/contacts' },
  invoice: { table: 'invoices', what: 'invoice', many: 'invoices', name: `'Invoice ' || COALESCE(invoice_number, '')`, link: (id: string) => `/invoices?open=${id}`, list: '/invoices' },
  item: { table: 'crm_items', what: 'record', many: 'records', name: 'title', link: (id: string) => `/records/item/${id}`, list: '/records' },
} as const;
export type ObservedType = keyof typeof KINDS;
const noteOf = (type: ObservedType) => (type === 'lead' ? 'lead_watch' : 'record_watch');
export type ObserverMode = 'add' | 'remove' | 'replace';
export const MAX_OBSERVERS = 50;

function kindOf(type: unknown): (typeof KINDS)[ObservedType] {
  if (typeof type !== 'string' || !Object.hasOwn(KINDS, type)) throw new BadRequestException('This kind of record has no observers');
  return KINDS[type as ObservedType];
}
/** Leads keep their own table (023); the others share one. */
const store = (type: ObservedType) => (type === 'lead' ? { table: 'lead_observers', col: 'lead_id', cols: 'tenant_id, lead_id, user_id', extra: '', where: '' } : { table: 'crm_observers', col: 'record_id', cols: 'tenant_id, record_id, user_id, record_type', extra: `, '${type}'`, where: ` AND o.record_type = '${type}'` });
const only = (type: ObservedType) => (type === 'invoice' ? ` AND invoice_type <> 'quote'` : '');

type Q = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };

async function record(q: Q, type: ObservedType, id: string): Promise<{ id: string; name: string; owner_id: string | null }> {
  const k = kindOf(type);
  const r = UUID.test(String(id)) ? await q.query(`SELECT id, ${k.name} AS name, owner_id FROM ${k.table} WHERE id = $1${only(type)}`, [id]) : { rows: [] };
  if (!r.rows[0]) throw new NotFoundException(`${k.what[0].toUpperCase()}${k.what.slice(1)} not found`);
  return r.rows[0];
}

async function read(q: Q, type: ObservedType, id: string): Promise<Observer[]> {
  const s = store(type);
  return (
    await q.query(`SELECT o.user_id, COALESCE(m.full_name, m.email) AS name FROM ${s.table} o JOIN tenant_members() m ON m.id = o.user_id WHERE o.${s.col} = $1${s.where} ORDER BY name`, [id])
  ).rows;
}

async function people(q: Q, raw: unknown): Promise<string[]> {
  if (raw !== undefined && raw !== null && !Array.isArray(raw)) throw new BadRequestException('user_ids must be a list of people');
  const ids = [...new Set(((raw as unknown[]) ?? []).filter((x): x is string => typeof x === 'string'))];
  if (ids.some((x) => !UUID.test(x))) throw new BadRequestException('Choose people from your team');
  if (ids.length > MAX_OBSERVERS) throw new BadRequestException(`A record can have at most ${MAX_OBSERVERS} observers`);
  return ids;
}

async function mustBeActive(q: Q, ids: string[]): Promise<void> {
  if (!ids.length) return;
  const ok = (await q.query(`SELECT id FROM tenant_members() WHERE status = 'active' AND id = ANY($1::uuid[])`, [ids])).rows.length;
  if (ok !== ids.length) throw new BadRequestException('Choose people who are active in your team');
}

/** One line on each record's own history: who started and who stopped observing. */
async function log(q: Q, ctx: Ctx, type: ObservedType, changes: { id: string; before: string[]; after: string[] }[]): Promise<void> {
  if (!changes.length) return;
  const names = (await q.query(`SELECT COALESCE(jsonb_object_agg(id, COALESCE(full_name, email)), '{}') AS n FROM tenant_members()`)).rows[0].n as Record<string, string>;
  const say = (ids: string[]) => ids.map((u) => names[u] ?? 'Someone who left').sort().join(', ').slice(0, 1000) || null;
  const rows = changes.map((c) => ({ id: c.id, old: say(c.before), now: say(c.after) }));
  const args = [ctx.tenantId, ctx.userId, rows.map((r) => r.id), rows.map((r) => r.old), rows.map((r) => r.now)];
  if (type === 'lead' || type === 'deal') {
    const t = type === 'lead' ? 'lead_activities (tenant_id, lead_id, activity_type, user_id, body)' : 'deal_activities (tenant_id, deal_id, activity_type, user_id, body)';
    await q.query(`INSERT INTO ${t} SELECT $1, x.id, 'updated', $2, 'Changed observers: ' || COALESCE(x.now, 'none') FROM unnest($3::uuid[], $4::text[], $5::text[]) AS x(id, old, now)`, args);
  } else {
    await q.query(`INSERT INTO crm_history (tenant_id, ${type}_id, kind, field, old_value, new_value, user_id) SELECT $1, x.id, 'field', 'Observers', x.old, x.now, $2 FROM unnest($3::uuid[], $4::text[], $5::text[]) AS x(id, old, now)`, args);
  }
}

export async function getObservers(db: DatabaseService, ctx: Ctx, type: ObservedType, id: string): Promise<Observer[]> {
  const q: Q = { query: (s, p) => db.query(s, p as any[], ctx) };
  await record(q, type, id);
  return read(q, type, id);
}

/** Adds to, takes from or replaces the observers of records the person may change. Whoever is added or taken off is told. */
async function change(client: PoolClient, ctx: Ctx, type: ObservedType, ids: string[], users: string[], mode: ObserverMode) {
  const k = kindOf(type);
  const s = store(type);
  let mine = await lockInScope(client, k.table, ids);
  if (type === 'invoice' && mine.length) mine = (await client.query(`SELECT id FROM invoices WHERE id = ANY($1::uuid[]) AND invoice_type <> 'quote'`, [mine])).rows.map((r) => r.id as string);
  const before = new Map<string, string[]>(mine.map((id) => [id, []]));
  for (const r of (await client.query(`SELECT o.${s.col} AS id, o.user_id FROM ${s.table} o WHERE o.${s.col} = ANY($1::uuid[])${s.where}`, [mine])).rows) before.get(r.id)!.push(r.user_id);
  const changes: { id: string; before: string[]; after: string[] }[] = [];
  const add: [string, string][] = [];
  const drop: [string, string][] = [];
  const full: string[] = [];
  for (const [id, now] of before) {
    const next = mode === 'replace' ? users : mode === 'remove' ? now.filter((u) => !users.includes(u)) : [...new Set([...now, ...users])];
    if (next.length > MAX_OBSERVERS) { full.push(id); continue; }
    const more = next.filter((u) => !now.includes(u));
    const less = now.filter((u) => !next.includes(u));
    if (!more.length && !less.length) continue;
    more.forEach((u) => add.push([id, u]));
    less.forEach((u) => drop.push([id, u]));
    changes.push({ id, before: now, after: next });
  }
  // First, while the person can certainly still see the records: taking themselves off can put one out of their reach.
  await log(client, ctx, type, changes);
  if (drop.length) await client.query(`DELETE FROM ${s.table} o USING unnest($1::uuid[], $2::uuid[]) AS x(id, u) WHERE o.${s.col} = x.id AND o.user_id = x.u${s.where}`, [drop.map((d) => d[0]), drop.map((d) => d[1])]);
  if (add.length) await client.query(`INSERT INTO ${s.table} (${s.cols}) SELECT $1, x.id, x.u${s.extra} FROM unnest($2::uuid[], $3::uuid[]) AS x(id, u) ON CONFLICT DO NOTHING`, [ctx.tenantId, add.map((a) => a[0]), add.map((a) => a[1])]);
  return { done: mine.filter((id) => !full.includes(id)), full, add, drop };
}

/** The observers of one record, as they should be from now on. */
export async function setObservers(db: DatabaseService, ctx: Ctx, type: ObservedType, id: string, raw: unknown, notes = new NotificationsService(db)): Promise<Observer[]> {
  const k = kindOf(type);
  const { rec, add, drop, now } = await db.transaction(async (client) => {
    const users = await people(client, raw);
    const rec = await record(client, type, id);
    const was = (await read(client, type, id)).map((o) => o.user_id);
    // Someone who has left the company may stay on the list; nobody new can be such a person.
    await mustBeActive(client, users.filter((u) => !was.includes(u)));
    const r = await change(client, ctx, type, [id], users, 'replace');
    if (!r.done.length) throw new ForbiddenException(`Your role does not let you change this ${k.what}, so you cannot choose who observes it.`);
    return { rec, add: r.add, drop: r.drop, now: await read(client, type, id) };
  }, ctx);
  if (add.length) await notes.notify(ctx, add.map((a) => a[1]), { type: noteOf(type), title: `You are now watching ${rec.name}`, link: k.link(id) });
  if (drop.length) await notes.notify(ctx, drop.map((d) => d[1]), { type: noteOf(type), title: `You are no longer watching ${rec.name}` });
  return now;
}

/** The same people for many records (group action and automation). `run` joins the messages of one action sent in batches. */
export async function bulkObservers(db: DatabaseService, ctx: Ctx, type: ObservedType, ids: string[], raw: unknown, mode: ObserverMode = 'add', run?: string, notes = new NotificationsService(db)) {
  const k = kindOf(type);
  if (!['add', 'remove', 'replace'].includes(mode)) throw new BadRequestException('Add, remove or replace observers');
  const r = await db.transaction(async (client) => {
    const users = await people(client, raw);
    if (!users.length && mode !== 'replace') throw new BadRequestException(`Choose at least one person to ${mode === 'add' ? 'add as an observer' : 'take off the observers'}`);
    if (mode !== 'remove') await mustBeActive(client, users);
    return change(client, ctx, type, ids, users, mode);
  }, ctx);
  const tell = async (pairs: [string, string][], one: string, many: string) => {
    for (const u of new Set(pairs.map((p) => p[1]))) {
      const count = pairs.filter((p) => p[1] === u).length;
      if (run) await notes.notifyRun(ctx, [u], run, { type: noteOf(type), count, one, many, link: k.list });
      else await notes.notify(ctx, [u], { type: noteOf(type), title: (count === 1 ? one : many).replace('{n}', String(count)), link: count === 1 ? k.link(pairs.find((p) => p[1] === u)![0]) : k.list });
    }
  };
  await tell(r.add, `You are now watching {n} ${k.what}`, `You are now watching {n} ${k.many}`);
  await tell(r.drop, `You are no longer watching {n} ${k.what}`, `You are no longer watching {n} ${k.many}`);
  return {
    updated: r.done.length,
    skipped: ids.filter((id) => !r.done.includes(id)).map((id) => ({ id, reason: r.full.includes(id) ? `It already has ${MAX_OBSERVERS} observers` : 'You cannot change this one, or it is already gone' })),
    done: r.done,
  };
}

/**
 * "Discuss in chat" (COL-03): opens the record's chat, made the first time with the person who asks, the responsible person and all
 * observers. Whoever can see the record may open it, and joins it.
 */
export async function openRecordChat(db: DatabaseService, ctx: Ctx, type: ObservedType, id: string): Promise<{ id: string; created: boolean }> {
  const k = kindOf(type);
  return db.transaction(async (client) => {
    const rec = await record(client, type, id);
    await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`chat:${id}`]);
    const there = (await client.query(`SELECT crm_join_record_chat($1, $2) AS id`, [type, id])).rows[0].id as string | null;
    if (there) return { id: there, created: false };
    const chat = randomUUID();
    const name = `${k.what[0].toUpperCase()}${k.what.slice(1)}: ${rec.name}`.replace(/^Invoice: Invoice/, 'Invoice').slice(0, 100);
    await client.query(`INSERT INTO chats (id, tenant_id, kind, name, created_by, record_type, record_id) VALUES ($1, $2, 'group', $3, $4, $5, $6)`, [chat, ctx.tenantId, name, ctx.userId, type, id]);
    const wanted = [ctx.userId, rec.owner_id, ...(await read(client, type, id)).map((o) => o.user_id)].filter((u): u is string => !!u);
    const active = (await client.query(`SELECT id FROM tenant_members() WHERE status = 'active' AND id = ANY($1::uuid[])`, [[...new Set(wanted)]])).rows.map((r) => r.id as string);
    await client.query(`INSERT INTO chat_members (tenant_id, chat_id, user_id) SELECT $1, $2, u FROM unnest($3::uuid[]) u`, [ctx.tenantId, chat, active]);
    await new NotificationsService(db).notify(ctx, active, { type: 'chat_added', title: `You were added to the chat “${name}”`, link: `/messenger?chat=${chat}` }, client);
    return { id: chat, created: true };
  }, ctx);
}

/** The record a chat is about, for its heading; no name for someone who may not open the record itself. */
export async function chatRecord(db: DatabaseService, ctx: Ctx, type: ObservedType, id: string): Promise<{ type: ObservedType; id: string; name: string; link: string } | null> {
  const k = kindOf(type);
  const r = await db.query(`SELECT ${k.name} AS name FROM ${k.table} WHERE id = $1`, [id], ctx);
  return r.rows[0] ? { type, id, name: r.rows[0].name as string, link: k.link(id) } : null;
}

/**
 * People added to a record's chat become its observers, if they are not already. That lets them open the record, so it takes someone who
 * may change it: run it in the transaction that lets them join, so a refusal undoes both.
 */
export async function observeFromChat(client: PoolClient, ctx: Ctx, type: ObservedType, id: string, users: string[]): Promise<void> {
  const k = kindOf(type);
  const rec = (await client.query(`SELECT owner_id FROM ${k.table} WHERE id = $1`, [id])).rows[0];
  if (!rec) throw new ConflictException(`The ${k.what} this chat is about is not there any more, or you cannot open it, so nobody can be added.`);
  const fresh = users.filter((u) => u !== rec.owner_id);
  if (!fresh.length) return;
  const r = await change(client, ctx, type, [id], fresh, 'add');
  if (r.full.length) throw new BadRequestException(`A record can have at most ${MAX_OBSERVERS} observers`);
  if (!r.done.length) throw new ForbiddenException(`Your role does not let you change this ${k.what}, so you cannot add people to its chat.`);
}
