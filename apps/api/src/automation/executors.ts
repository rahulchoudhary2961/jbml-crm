import { randomInt } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { sellerOfSetting } from '../common/sellers.js';
import { NotificationsService } from '../collab/notifications.service.js';
import { ChatService } from '../collab/chat.service.js';
import { getObservers, setObservers, type ObservedType } from '../collab/observers.js';
import { LeadsService } from '../leads/leads.service.js';
import { LeadStagesService } from '../leads/lead-stages.service.js';
import { LeadConversionService } from '../leads/lead-conversion.service.js';
import { AssignmentRulesService } from '../assignment-rules/assignment-rules.service.js';
import { DealsService } from '../deals/deals.service.js';
import { InvoicesService } from '../invoices/invoices.service.js';
import { ContactsService } from '../contacts/contacts.service.js';
import { CompaniesService } from '../contacts/companies.service.js';
import { ActivitiesService } from '../activities/activities.service.js';
import { TasksService } from '../tasks/tasks.service.js';
import { PeopleService } from '../tasks/people.service.js';
import { ExceptionsService } from '../exceptions/exceptions.service.js';
import { RecordProductsService } from '../record-products/record-products.service.js';
import { DocumentsService } from '../documents/documents.service.js';
import { publicDocumentLink } from '../documents/public-link.js';
import { PostgresFileStorage } from '../documents/storage.js';
import { HistoryService } from '../history/history.service.js';
import { ItemsService } from '../record-types/items.service.js';
import { RecordTypesService } from '../record-types/record-types.service.js';
import { CustomFieldsService } from '../custom-fields/custom-fields.service.js';
import { canEditSql, requirePipelineAdd, withCompanyWide } from '../common/access.js';
import { moveToBin } from '../common/recycle.js';
import { requestWho } from '../common/request-context.js';
import { FIELDS, type AutoEntity } from './catalogue.js';
import { loadRecord, pipelineOf, stagesOf, stageOf, LINK, WHAT, type Q } from './records.js';
import { istParts, istToUtc, toWorkingTime, type Schedule } from './timing.js';
import { fieldValue } from './conditions.js';
import { NUMERIC, TYPE_NAME, VALUE_COLS, cleanValue, peopleIn, sayValue, usableIn, valuesFor, type CompanyValue, type Overlay, type ValueType } from './company-values.js';
import { MONEY, fillText, inr, lookup, type Scope } from './values.js';

/** What a rule gets when it runs: who it acts as, the record, its settings with values filled in, and the clock. */
export type X = {
  tenantId: string;
  /** The person the rule acts as ("change on behalf of", else the record's owner). */
  userId: string;
  entity: AutoEntity;
  recordId: string;
  record: Record<string, any>;
  s: Record<string, any>;
  ruleId: string | null;
  runId: string | null;
  now: Date;
  /** Test mode: check everything and say what would happen, change nothing. */
  test: boolean;
  schedule: Schedule;
  daysOff: Set<string>;
  /** The settings before their values were filled in, and what they are filled from: for the rules that must read a variable as they write it. */
  raw?: Record<string, any>;
  scope?: Scope;
  /** Test mode: what the rules before this one would have made of the variables. */
  overlay?: Overlay;
};
/** What a rule did. `stop` ends the rest of the run (the record moved on). */
export type Outcome = { message: string; result?: Record<string, unknown>; stop?: string; skipped?: boolean };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail = (m: string): never => {
  throw new BadRequestException(m);
};
const text = (v: unknown, what: string, max = 5000) => {
  const t = typeof v === 'string' ? v.trim() : v === null || v === undefined ? '' : String(v as string).trim();
  if (!t) fail(`${what} is empty`);
  return t.slice(0, max);
};
/** A day the way people here write it: 26 Dec 2026. */
const dayInIndia = (d: Date | string) => new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }).replace('Sept', 'Sep');
const DAY = 24 * 3600 * 1000;
const offsetMs = (o: any) => {
  const n = Number(o?.amount ?? 0);
  const u = o?.unit === 'minutes' ? 60_000 : o?.unit === 'hours' ? 3600_000 : DAY;
  return Number.isFinite(n) && n >= 0 ? n * u : DAY;
};
/** A deadline: so long after the rule runs, or after a date of the record (`from`), at a clock time in India when one is given (`at`). */
export function deadlineOf(x: Pick<X, 'now' | 'record'>, setting: unknown): Date {
  const o = (setting ?? { amount: 1, unit: 'days' }) as { from?: string; at?: string };
  let base = x.now;
  if (o.from) {
    const v = fieldValue(x.record, o.from);
    if (v === null || v === undefined || v === '') fail('The record has no date to count the deadline from');
    base = /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? istToUtc(String(v)) : new Date(String(v));
    if (Number.isNaN(base.getTime())) fail('The field the deadline counts from is not a date');
  }
  const at = new Date(base.getTime() + offsetMs(o));
  return o.at && /^([01]\d|2[0-3]):[0-5]\d$/.test(o.at) ? istToUtc(istParts(at).date, o.at) : at;
}

/**
 * The rules themselves (CRM-44). Each one goes through the service that owns the record, as the person the rule acts as, under
 * row-level security, so every check a person meets on screen applies to the rule too, and the record's history shows that person.
 */
export class AutomationExecutors {
  readonly notifications: NotificationsService;
  readonly leads: LeadsService;
  readonly leadStages: LeadStagesService;
  readonly deals: DealsService;
  readonly invoices: InvoicesService;
  readonly contacts: ContactsService;
  readonly companies: CompaniesService;
  readonly activities: ActivitiesService;
  readonly tasks: TasksService;
  readonly chat: ChatService;
  readonly exceptions: ExceptionsService;
  readonly products: RecordProductsService;
  readonly documents: DocumentsService;
  readonly history: HistoryService;
  readonly conversion: LeadConversionService;
  readonly items: ItemsService;
  readonly recordTypes: RecordTypesService;

  constructor(private db: DatabaseService) {
    this.notifications = new NotificationsService(db);
    this.leadStages = new LeadStagesService(db);
    this.leads = new LeadsService(db, new AssignmentRulesService(db, this.notifications), this.notifications, this.leadStages);
    this.deals = new DealsService(db, this.notifications);
    this.invoices = new InvoicesService(db);
    this.contacts = new ContactsService(db);
    this.companies = new CompaniesService(db);
    this.activities = new ActivitiesService(db, this.notifications);
    const people = new PeopleService(db);
    this.tasks = new TasksService(db, people, this.notifications);
    this.chat = new ChatService(db, people, this.tasks, this.notifications);
    this.exceptions = new ExceptionsService(db);
    this.products = new RecordProductsService(db);
    this.documents = new DocumentsService(db, new PostgresFileStorage(db));
    this.history = new HistoryService(db);
    this.conversion = new LeadConversionService(db, this.notifications);
    this.recordTypes = new RecordTypesService(db);
    this.items = new ItemsService(db, new CustomFieldsService(db), this.recordTypes);
  }

  /** Runs a rule as its person. */
  run(type: string, x: X): Promise<Outcome> {
    const fn = (this as unknown as Record<string, (x: X) => Promise<Outcome>>)[`r_${type}`];
    if (!fn) return Promise.reject(new Error('This rule cannot run yet'));
    return requestWho.run({ tenantId: x.tenantId, userId: x.userId }, () => fn.call(this, x));
  }

  // ---- helpers -------------------------------------------------------------------------------------------------------------------

  private ctx(x: X) {
    return { tenantId: x.tenantId, userId: x.userId };
  }
  private q(x: X): Q {
    return { query: (sql, params = []) => this.db.query(sql, params as any[], this.ctx(x)) };
  }

  /** People from a setting: ids, "owner" (the record's owner) or "me" (the person the rule acts as). Only active members count. */
  private async people(x: X, v: unknown, what = 'people'): Promise<string[]> {
    // A variable or constant in the list may itself hold several people.
    const list = (Array.isArray(v) ? v.flat() : typeof v === 'string' && v ? v.split(',') : []).filter((p) => p !== null && p !== undefined).map((p) => String(p as string).trim()).filter(Boolean);
    const ids = [...new Set(list.map((p) => (p === 'owner' ? x.record.owner_id : p === 'me' ? x.userId : p)).filter((p): p is string => typeof p === 'string' && UUID.test(p)))];
    if (!ids.length) fail(`Choose the ${what}`);
    const active = (await this.q(x).query(`SELECT id FROM tenant_members() WHERE id = ANY($1::uuid[]) AND status = 'active'`, [ids])).rows.map((r) => r.id as string);
    if (!active.length) fail(`None of the ${what} is an active member of this company`);
    return ids.filter((i) => active.includes(i));
  }
  private async person(x: X, v: unknown, fallback: string | null, what: string): Promise<string> {
    if (v === undefined || v === null || v === '') {
      if (!fallback) fail(`Choose the ${what}`);
      return fallback as string;
    }
    return (await this.people(x, [v], what))[0];
  }
  private async name(x: X, id: string | null | undefined) {
    if (!id) return 'nobody';
    return (await this.q(x).query(`SELECT COALESCE(full_name, email) AS n FROM tenant_members() WHERE id = $1`, [id])).rows[0]?.n ?? 'someone';
  }
  private dealOrLinked(x: X): string | null {
    return x.entity === 'deal' ? x.recordId : (x.record.deal_id ?? null);
  }

  /** Moves the record to a stage through its own service, as the person: the same checks as dragging it on the board. */
  async moveTo(x: X, stage: string, reason: string): Promise<string> {
    const stages = await stagesOf(this.q(x), x.entity, pipelineOf(x.entity, x.record));
    const target = stages.find((s) => s.key === stage);
    if (!target) fail('That stage no longer exists');
    if (x.test) return target!.name;
    if (x.entity === 'lead') {
      if (stage === 'converted') fail('Use “Create using source” to convert a lead');
      const r = await this.leads.updateLead(x.tenantId, x.recordId, { status: stage, ...(target!.semantic === 'lost' ? { lost_reason: reason } : {}) }, x.userId);
      if (!r) fail('The lead was not found');
    } else if (x.entity === 'deal') {
      await this.deals.updateDeal(this.ctx(x), x.recordId, { stage_id: stage, ...(target!.semantic === 'lost' ? { lost_reason: reason } : {}) });
    } else if (x.entity === 'item') {
      await this.items.changeStage(this.ctx(x), x.recordId, stage);
    } else {
      await this.invoices.moveToStage(this.ctx(x), x.recordId, stage);
    }
    return target!.name;
  }

  // ---- Employee alerts -----------------------------------------------------------------------------------------------------------

  async r_notify(x: X): Promise<Outcome> {
    const to = await this.people(x, x.s.to, 'people to tell');
    const body = text(x.s.text, 'The message', 300);
    if (x.test) return { message: `Would tell ${to.length} ${to.length === 1 ? 'person' : 'people'}: “${body}”` };
    // Notifications skip the sender, so the rule's person is told too when chosen: the notice comes from no one.
    await this.notifications.notify({ tenantId: x.tenantId }, to, { type: 'automation', title: body, link: LINK(x.entity, x.recordId) });
    return { message: `Told ${to.length} ${to.length === 1 ? 'person' : 'people'}` };
  }

  async r_comment(x: X): Promise<Outcome> {
    const body = text(x.s.text, 'The comment');
    if (x.test) return { message: `Would add the comment “${body.slice(0, 80)}”` };
    if (x.entity === 'lead') await this.leads.addNote(this.ctx(x), x.recordId, body);
    else if (x.entity === 'deal') await this.deals.addActivity(this.ctx(x), x.recordId, { type: 'note', body });
    else if (x.entity === 'item') await this.history.add(this.ctx(x), 'item', x.recordId, { type: 'note', body });
    else await this.history.add(this.ctx(x), 'invoice', x.recordId, { type: 'note', body });
    return { message: 'Added a comment' };
  }

  async r_group_chat_create(x: X): Promise<Outcome> {
    const name = text(x.s.name, 'The chat name', 100);
    const members = await this.people(x, x.s.members, 'members');
    if (x.test) return { message: `Would make the group chat “${name}” with ${members.length} people` };
    const r = await this.chat.createGroup(this.ctx(x), { name, member_ids: members });
    return { message: `Made the group chat “${name}”`, result: { chat_id: r.id } };
  }

  async r_group_chat_add(x: X): Promise<Outcome> {
    const chat = String(x.s.chat_id ?? '');
    if (!UUID.test(chat)) fail('Choose the chat (a chat made by an earlier rule)');
    const members = await this.people(x, x.s.members, 'members');
    if (x.test) return { message: `Would add ${members.length} people to the chat` };
    await this.chat.addMembers(this.ctx(x), chat, members);
    return { message: `Added ${members.length} ${members.length === 1 ? 'person' : 'people'} to the chat` };
  }

  async r_group_chat_send(x: X): Promise<Outcome> {
    const chat = String(x.s.chat_id ?? '');
    if (!UUID.test(chat)) fail('Choose the chat (a chat made by an earlier rule)');
    const body = text(x.s.text, 'The message', 10000);
    if (x.test) return { message: `Would send “${body.slice(0, 80)}” to the chat` };
    await this.chat.send(this.ctx(x), chat, { body });
    return { message: 'Sent a message to the chat' };
  }

  async r_direct_message(x: X): Promise<Outcome> {
    const to = await this.person(x, x.s.to, null, 'person to write to');
    if (to === x.userId) fail('The rule acts as this person: choose someone else to write to');
    const body = text(x.s.text, 'The message', 10000);
    if (x.test) return { message: `Would write to ${await this.name(x, to)}: “${body.slice(0, 80)}”` };
    const chat = await this.chat.openDirect(this.ctx(x), to);
    await this.chat.send(this.ctx(x), chat.id, { body });
    return { message: `Wrote to ${await this.name(x, to)}`, result: { chat_id: chat.id } };
  }

  // ---- Repeat sales --------------------------------------------------------------------------------------------------------------

  async r_repeat_lead(x: X): Promise<Outcome> {
    const contact = x.record.contact_id ?? null;
    const company = x.record.company_id ?? null;
    if (!contact && !company) fail('A repeat lead needs a client: link a contact or company first');
    const owner = await this.person(x, x.s.owner, x.record.owner_id ?? x.userId, 'owner');
    const name = text(x.s.name || `Repeat: ${x.record.name ?? ''}`, 'The lead name', 200);
    if (x.test) return { message: `Would make the repeat lead “${name}”` };
    const lead = await this.leads.createLead(x.tenantId, { name, contact_id: contact, company_id: company, owner_id: owner, source: 'Repeat sale' }, x.userId);
    return { message: `Made the repeat lead “${name}”`, result: { lead_id: lead.id } };
  }

  async r_copy_deal(x: X): Promise<Outcome> {
    return this.copyDeal(x, x.s.pipeline_id || x.record.pipeline_id, null, text(x.s.name || `${x.record.name} (Copy)`, 'The deal name', 200), x.s.copy_timeline === true);
  }

  private async copyDeal(x: X, pipelineId: string, stage: string | null, name: string, timeline: boolean): Promise<Outcome> {
    if (!UUID.test(String(pipelineId))) fail('Choose a pipeline');
    const owner = await this.person(x, x.s.owner, x.record.owner_id ?? x.userId, 'owner');
    await requirePipelineAdd(this.db, this.ctx(x), pipelineId).catch(async () => fail(`${await this.name(x, x.userId)} may not add deals to that pipeline`));
    if (stage && stage !== 'won' && stage !== 'lost' && !(await this.q(x).query(`SELECT 1 FROM pipeline_stages WHERE id = $1 AND pipeline_id = $2`, [stage, pipelineId])).rows.length) {
      fail('That stage is not in the pipeline');
    }
    if (x.test) return { message: `Would copy the deal as “${name}”` };
    const d = x.record;
    // The amount, currency, product lines and visibility come from the deal itself, in the creation, with a link back to it.
    const copy = await this.deals.createDeal(this.ctx(x), {
      name, pipeline_id: pipelineId, stage_id: stage && stage !== 'won' && stage !== 'lost' ? stage : undefined, owner_id: owner,
      start_date: d.start_date ?? undefined, expected_close_date: d.expected_close_date ?? undefined, contact_id: d.contact_id ?? undefined, company_id: d.company_id ?? undefined,
      source: d.source ?? undefined, deal_type: d.deal_type ?? undefined, description: d.description ?? undefined, custom: d.custom ?? undefined,
    }, x.recordId);
    if (timeline) {
      await this.db.transaction(async (client) => {
        // Old notes are not news: they do not make the copy ask for attention.
        await client.query(`SELECT set_config('app.skip_attention', 'on', true)`);
        await client.query(
          `INSERT INTO deal_activities (tenant_id, deal_id, activity_type, old_value, new_value, user_id, body, created_at)
           SELECT tenant_id, $2, activity_type, old_value, new_value, user_id, body, created_at FROM deal_activities
            WHERE deal_id = $1 AND activity_type NOT IN ('created', 'copied')`,
          [x.recordId, copy.id]
        );
      }, this.ctx(x));
    }
    return { message: `Copied the deal as “${name}”`, result: { deal_id: copy.id } };
  }

  private async activity(x: X, kind: string): Promise<Outcome> {
    if (!['call', 'meeting', 'todo'].includes(kind)) fail('Choose a call, meeting or to-do');
    const subject = text(x.s.subject || 'Contact customer', 'The subject', 200);
    const responsible = await this.person(x, x.s.responsible, x.record.owner_id ?? x.userId, 'responsible person');
    const deadline = deadlineOf(x, x.s.due_in);
    if (x.test) return { message: `Would plan a ${kind === 'todo' ? 'to-do' : kind} “${subject}”` };
    const a = await this.activities.create(this.ctx(x), {
      type: x.entity === 'quote' ? 'invoice' : x.entity, id: x.recordId, kind, subject, description: x.s.description || undefined,
      deadline: deadline.toISOString(), responsible_id: responsible, auto_complete: x.s.auto_complete !== false, add_to_calendar: x.s.add_to_calendar === true,
    });
    return { message: `Planned a ${kind === 'todo' ? 'to-do' : kind}: ${subject}`, result: { activity_id: a.id } };
  }
  r_plan_activity(x: X) {
    return this.activity(x, x.s.kind || 'todo');
  }
  r_schedule_call(x: X) {
    return this.activity(x, 'call');
  }
  r_schedule_meeting(x: X) {
    return this.activity(x, 'meeting');
  }

  // ---- Manage items --------------------------------------------------------------------------------------------------------------

  async r_modify_item(x: X): Promise<Outcome> {
    const fields = (x.s.fields && typeof x.s.fields === 'object' ? x.s.fields : {}) as Record<string, unknown>;
    const allowed = FIELDS[x.entity].filter((f) => f.editable).map((f) => f.key);
    const patch: Record<string, unknown> = {};
    const custom: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(fields)) {
      if (k.startsWith('custom.')) custom[k.slice(7)] = v;
      else if (allowed.includes(k)) patch[k] = v === '' ? null : v;
      else fail(`“${k}” cannot be changed by a rule`);
    }
    if (Object.keys(custom).length) patch.custom = custom;
    if (!Object.keys(patch).length) fail('Choose at least one field');
    // Fields with many values (phone numbers, emails) are added to, or replaced.
    if (x.s.mode === 'append') {
      for (const k of ['phones', 'emails']) {
        if (patch[k] === undefined) continue;
        const now = (x.record[k] ?? []) as unknown[];
        const add = (Array.isArray(patch[k]) ? patch[k] : String(patch[k] as string).split(',')) as unknown[];
        patch[k] = [...now.map((p: any) => p?.value ?? p), ...add.map((a) => String(a as string).trim()).filter(Boolean)];
      }
    }
    for (const k of ['value', 'expected_value', 'win_probability']) if (patch[k] !== undefined && patch[k] !== null) patch[k] = Number(patch[k]);
    if (x.test) return { message: `Would change ${Object.keys(fields).join(', ')}` };
    if (x.entity === 'lead') await this.leads.updateLead(x.tenantId, x.recordId, patch, x.userId);
    else if (x.entity === 'deal') await this.deals.updateDeal(this.ctx(x), x.recordId, patch);
    else if (x.entity === 'item') await this.items.updateFields(this.ctx(x), x.recordId, patch as { title?: string; custom?: Record<string, unknown> });
    else await this.invoices.updateInvoice(x.tenantId, x.recordId, patch, x.userId);
    const names = new Map((await this.q(x).query(`SELECT code, label FROM custom_fields WHERE code = ANY($1::text[])`, [Object.keys(custom)])).rows.map((r) => [`custom.${r.code}`, r.label as string]));
    return { message: `Changed ${Object.keys(fields).map((k) => FIELDS[x.entity].find((f) => f.key === k)?.label ?? names.get(k) ?? k).join(', ')}` };
  }

  async r_change_observers(x: X): Promise<Outcome> {
    if (x.entity === 'quote') fail('Quotes have no observers');
    const kind = x.entity as ObservedType;
    const list = await this.people(x, x.s.people, 'people');
    const now = (await getObservers(this.db, this.ctx(x), kind, x.recordId)).map((o) => o.user_id);
    const next = x.s.action === 'replace' ? list : x.s.action === 'remove' ? now.filter((u) => !list.includes(u)) : [...new Set([...now, ...list])];
    if (x.test) return { message: `Would set ${next.length} observers` };
    await setObservers(this.db, this.ctx(x), kind, x.recordId, next);
    return { message: `Observers: ${next.length}` };
  }

  /**
   * Gives the record to the next person: in order, at random, or the first available. People away (member_away) and, when asked, people
   * off work (outside the company's working hours or on a day off) are skipped. If everyone is skipped the owner stays and the company's
   * admins are told, rather than failing silently.
   */
  async r_change_responsible(x: X): Promise<Outcome> {
    const list = await this.people(x, x.s.people, 'people');
    const today = istParts(x.now).date;
    let pool = list;
    if (x.s.skip_absent !== false) {
      const away = (await this.q(x).query(`SELECT user_id FROM member_away WHERE user_id = ANY($1::uuid[]) AND away_until >= $2::date`, [list, today])).rows.map((r) => r.user_id as string);
      pool = pool.filter((u) => !away.includes(u));
    }
    if (x.s.skip_off_work === true && toWorkingTime(x.now, x.schedule, x.daysOff, { hours: true }).getTime() !== x.now.getTime()) pool = [];
    if (!pool.length) {
      if (!x.test) {
        const admins = (await this.q(x).query(`SELECT id FROM tenant_members() WHERE role IN ('owner', 'admin') AND status = 'active'`)).rows.map((r) => r.id as string);
        await this.notifications.notify({ tenantId: x.tenantId }, admins, {
          type: 'automation',
          title: `Nobody was free to take ${WHAT[x.entity]} “${String(x.record.name ?? x.record.invoice_number ?? '').slice(0, 80)}”, so its owner stays. Check the rule's people.`,
          link: LINK(x.entity, x.recordId),
        });
      }
      return { message: 'Everyone was away or off work: the owner stays and the admins were told', skipped: true };
    }
    let pick: string;
    if (x.s.mode === 'random') pick = pool[Math.floor(Math.random() * pool.length)];
    else if (x.s.mode === 'first_available') pick = pool[0];
    else {
      // In order: the next one after the person this rule gave a record to last time.
      const last = x.ruleId
        ? (await this.db.query(`SELECT result->>'owner_id' AS o FROM automation_steps WHERE rule_id = $1 AND status = 'done' AND result ? 'owner_id' ORDER BY finished_at DESC LIMIT 1`, [x.ruleId], { tenantId: x.tenantId, system: true })).rows[0]?.o
        : null;
      const i = last ? list.indexOf(last) : -1;
      const order = [...list.slice(i + 1), ...list.slice(0, i + 1)];
      pick = order.find((u) => pool.includes(u)) ?? pool[0];
    }
    if (x.test) return { message: `Would give it to ${await this.name(x, pick)}` };
    if (pick !== x.record.owner_id) {
      if (x.entity === 'lead') await this.leads.updateLead(x.tenantId, x.recordId, { owner_id: pick }, x.userId);
      else if (x.entity === 'deal') await this.deals.updateDeal(this.ctx(x), x.recordId, { owner_id: pick });
      else if (x.entity === 'item') await this.items.changeOwner(this.ctx(x), x.recordId, pick);
      else {
        const ok = await this.db.transaction(async (c) => {
          const r = await c.query(`SELECT ${canEditSql('invoices', 'i')} AS ok, owner_id FROM invoices i WHERE id = $1 FOR UPDATE`, [x.recordId]);
          if (!r.rows[0]?.ok) return false;
          await withCompanyWide(c, () => c.query(`UPDATE invoices SET owner_id = $2, updated_at = now() WHERE id = $1`, [x.recordId, pick]));
          await c.query(`INSERT INTO crm_history (tenant_id, invoice_id, kind, old_value, new_value, user_id) VALUES ($1, $2, 'owner_change', $3, $4, $5)`, [x.tenantId, x.recordId, r.rows[0].owner_id, pick, x.userId]);
          return true;
        }, this.ctx(x));
        if (!ok) fail(`${await this.name(x, x.userId)} may not change this ${WHAT[x.entity]}`);
      }
    }
    return { message: `Gave it to ${await this.name(x, pick)}`, result: { owner_id: pick } };
  }

  async r_change_stage(x: X): Promise<Outcome> {
    const stage = String(x.s.stage ?? '');
    if (!stage) fail('Choose a stage');
    if (stage === stageOf(x.entity, x.record)) return { message: 'Already in that stage', skipped: true };
    const name = await this.moveTo(x, stage, 'Moved by an automation rule');
    if (x.test) return { message: `Would move it to “${name}”`, stop: 'Moved to another stage' };
    return { message: `Moved it to “${name}”`, stop: `Moved to “${name}” by a rule` };
  }

  private async toPipeline(x: X, pipelineId: string, stage: string | null): Promise<Outcome> {
    if (x.entity !== 'deal') fail('Only deals have pipelines');
    if (!UUID.test(String(pipelineId))) fail('Choose a pipeline');
    if (pipelineId === x.record.pipeline_id) fail('The deal is already in that pipeline');
    const target = stage || (await this.q(x).query(`SELECT id FROM pipeline_stages WHERE pipeline_id = $1 ORDER BY position LIMIT 1`, [pipelineId])).rows[0]?.id;
    if (!target) fail('That pipeline has no stages');
    const st = (await this.q(x).query(`SELECT id, name, win_probability FROM pipeline_stages WHERE id = $1 AND pipeline_id = $2`, [target, pipelineId])).rows[0];
    if (!st) fail('That stage is not in the pipeline');
    await requirePipelineAdd(this.db, this.ctx(x), pipelineId).catch(() => fail('The person the rule acts as may not add deals to that pipeline'));
    if (x.test) return { message: `Would move the deal to “${st.name}” in another pipeline`, stop: 'Moved to another pipeline' };
    await this.db.transaction(async (c) => {
      const cur = (await c.query(`SELECT ${canEditSql('deals', 'd')} AS ok, stage_id FROM deals d WHERE id = $1 FOR UPDATE`, [x.recordId])).rows[0];
      if (!cur) fail('The deal was not found');
      if (!cur.ok) fail('The person the rule acts as may not change this deal');
      await withCompanyWide(c, () => c.query(`UPDATE deals SET pipeline_id = $2, stage_id = $3, win_probability = COALESCE($4, win_probability), status = 'open', updated_at = now() WHERE id = $1`, [x.recordId, pipelineId, st.id, st.win_probability]));
      await c.query(`INSERT INTO deal_activities (tenant_id, deal_id, activity_type, old_value, new_value, user_id, body) VALUES ($1, $2, 'stage_change', $3, $4, $5, 'Moved to another pipeline')`, [x.tenantId, x.recordId, cur.stage_id, st.id, x.userId]);
    }, this.ctx(x));
    return { message: `Moved the deal to “${st.name}” in another pipeline`, stop: 'Moved to another pipeline by a rule' };
  }
  r_change_pipeline(x: X) {
    return this.toPipeline(x, x.s.pipeline_id, x.s.stage || null);
  }
  /** A tunnel (CRM-36): when the deal reaches this stage, copy it or move it to a stage of another pipeline. */
  async r_tunnel(x: X): Promise<Outcome> {
    if (x.s.mode === 'move') return this.toPipeline(x, x.s.pipeline_id, x.s.stage || null);
    if (x.s.pipeline_id === x.record.pipeline_id) fail('A tunnel goes to another pipeline');
    return this.copyDeal(x, x.s.pipeline_id, x.s.stage || null, text(x.s.name || x.record.name, 'The deal name', 200), false);
  }

  async r_delete_item(x: X): Promise<Outcome> {
    if (x.test) return { message: 'Would move it to the recycle bin', stop: 'Deleted' };
    if (x.entity === 'invoice') {
      await this.invoices.removeInvoice(x.tenantId, x.recordId, x.userId);
      return { message: 'Cancelled the invoice (invoices are cancelled, not deleted)', stop: 'Cancelled by a rule' };
    }
    if (x.entity === 'item') {
      await this.items.remove(this.ctx(x), x.recordId);
      return { message: 'Moved it to the recycle bin', stop: 'Deleted by a rule' };
    }
    const table = x.entity === 'lead' ? 'leads' : x.entity === 'deal' ? 'deals' : 'invoices';
    const moved = await this.db.transaction(async (c) => {
      const ok = (await c.query(`SELECT 1 FROM ${table} WHERE id = $1 AND (SELECT crm_level($2, 'delete')) <> 'none'`, [x.recordId, x.entity])).rows.length;
      if (!ok) fail('The person the rule acts as may not delete it');
      return moveToBin(c, table, [x.recordId], x.userId);
    }, this.ctx(x));
    if (!moved.length) fail('It was already deleted');
    return { message: 'Moved it to the recycle bin', stop: 'Deleted by a rule' };
  }

  async r_create_item(x: X): Promise<Outcome> {
    const what = String(x.s.entity ?? 'deal');
    const name = text(x.s.name, 'The name', 200);
    const owner = await this.person(x, x.s.owner, x.record.owner_id ?? x.userId, 'owner');
    const link = x.s.link_client !== false;
    const contactId = link ? (x.record.contact_id ?? null) : null;
    const companyId = link ? (x.record.company_id ?? null) : null;
    if (!['lead', 'deal', 'contact', 'company'].includes(what)) fail('Choose a lead, deal, contact or company');
    if (x.test) return { message: `Would add the ${what} “${name}”` };
    let id: string;
    if (what === 'lead') id = (await this.leads.createLead(x.tenantId, { name, owner_id: owner, contact_id: contactId, company_id: companyId }, x.userId)).id;
    else if (what === 'deal') {
      const pipeline = x.s.pipeline_id || x.record.pipeline_id || (await this.q(x).query(`SELECT id FROM pipelines ORDER BY is_default DESC, name LIMIT 1`)).rows[0]?.id;
      id = (await this.deals.createDeal(this.ctx(x), { name, pipeline_id: pipeline, owner_id: owner, contact_id: contactId ?? undefined, company_id: companyId ?? undefined })).id;
    } else if (what === 'contact') {
      const [first, ...rest] = name.split(/\s+/);
      id = (await this.contacts.createContact(x.tenantId, { first_name: first, last_name: rest.join(' ') || undefined, company_id: companyId }, x.userId)).id;
    } else id = (await this.companies.createCompany(x.tenantId, { name }, x.userId)).id;
    return { message: `Added the ${what} “${name}”`, result: { id } };
  }

  async r_create_from_source(x: X): Promise<Outcome> {
    if (x.entity === 'lead') {
      if (x.record.status === 'converted') fail('The lead is already converted');
      if (x.test) return { message: 'Would convert the lead', stop: 'Converted' };
      const r = await this.conversion.convertLead(this.ctx(x), x.recordId, { pipeline_id: x.s.pipeline_id || undefined, skip_duplicate_check: true });
      // The lead's open activities are closed after conversion, unless the rule keeps them.
      if (x.s.keep_activities !== true) {
        await this.db.query(`UPDATE crm_activities SET completed_at = now(), completed_by = $2 WHERE lead_id = $1 AND completed_at IS NULL AND kind <> 'incoming'`, [x.recordId, x.userId], this.ctx(x));
      }
      return { message: 'Converted the lead', result: { deal_id: r.deal?.id ?? null, contact_id: r.contact?.id ?? null, company_id: r.company_id ?? null }, stop: 'Converted by a rule' };
    }
    const make = x.s.make === 'invoice' ? 'invoice' : 'quote';
    if (x.entity !== 'deal') fail('Quotes and invoices are made from a deal');
    if (x.test) return { message: `Would make a ${make} from the deal` };
    const inv = await this.invoices.createInvoice(x.tenantId, { invoice_type: make, deal_id: x.recordId, owner_id: x.record.owner_id ?? undefined, own_company_id: sellerOfSetting(x.s.seller) }, x.userId);
    return { message: `Made ${make} ${inv.invoice_number}`, result: { [`${make}_id`]: inv.id } };
  }

  async r_add_event(x: X): Promise<Outcome> {
    const type = ['note', 'call', 'email'].includes(x.s.type) ? (x.s.type as string) : 'note';
    const body = text(x.s.text, 'The text');
    if (x.test) return { message: `Would add a ${type === 'note' ? 'note' : type === 'call' ? 'phone call' : 'sent email'} to the timeline` };
    if (x.entity === 'lead') await this.leads.addNote(this.ctx(x), x.recordId, type === 'note' ? body : `${type === 'call' ? 'Phone call' : 'Email sent'}: ${body}`);
    else if (x.entity === 'deal') await this.deals.addActivity(this.ctx(x), x.recordId, { type, body });
    else await this.history.add(this.ctx(x), 'invoice', x.recordId, { type, body });
    return { message: 'Added to the timeline' };
  }

  async r_create_contact_for_lead(x: X): Promise<Outcome> {
    if (x.entity !== 'lead') fail('Only for leads');
    if (x.record.contact_id) return { message: 'The lead already has a contact', result: { contact_id: x.record.contact_id }, skipped: true };
    const first = x.record.first_name || String(x.record.name ?? '').split(/\s+/)[0];
    const last = x.record.first_name ? x.record.last_name : String(x.record.name ?? '').split(/\s+/).slice(1).join(' ');
    if (x.test) return { message: `Would add the contact ${first}` };
    const c = await this.contacts.createContact(x.tenantId, { first_name: first, last_name: last || undefined, email: x.record.email ?? undefined, phone: x.record.phone ?? undefined, title: x.record.title ?? undefined, company_id: x.record.company_id ?? null }, x.userId);
    await this.leads.updateLead(x.tenantId, x.recordId, { contact_id: c.id }, x.userId);
    return { message: `Added the contact ${first}`, result: { contact_id: c.id } };
  }

  async r_end_tasks(x: X): Promise<Outcome> {
    const stages = (Array.isArray(x.s.stages) ? x.s.stages : []).map(String);
    if (!stages.length) fail('Choose the stages');
    // Tasks this record's rules made in those stages, still open.
    const ids = (await this.db.query(
      `SELECT s.result->>'task_id' AS id FROM automation_steps s JOIN automation_runs r ON r.id = s.run_id
        WHERE r.record_id = $1 AND r.stage = ANY($2::text[]) AND s.status = 'done' AND s.result ? 'task_id'`,
      [x.recordId, stages], { tenantId: x.tenantId, system: true }
    )).rows.map((r) => r.id as string);
    const open = ids.length ? (await this.q(x).query(`SELECT id FROM tasks WHERE id = ANY($1::uuid[]) AND status <> 'done'`, [ids])).rows.map((r) => r.id as string) : [];
    if (x.test) return { message: `Would end ${open.length} task${open.length === 1 ? '' : 's'}` };
    for (const id of open) await this.tasks.updateTask(this.ctx(x), id, { status: 'done' }, { system: true });
    return { message: `Ended ${open.length} task${open.length === 1 ? '' : 's'}` };
  }

  async r_create_task(x: X): Promise<Outcome> {
    const title = text(x.s.title, 'The task title', 500);
    const responsible = await this.person(x, x.s.responsible, x.record.owner_id ?? x.userId, 'responsible person');
    const deadline = deadlineOf(x, x.s.due_in);
    if (x.test) return { message: `Would create the task “${title}”` };
    const t = await this.tasks.createTask(this.ctx(x), {
      title, description: x.s.description || undefined, responsible_id: responsible, deadline: deadline.toISOString(),
      related_type: x.entity === 'quote' ? 'invoice' : x.entity, related_id: x.recordId,
    } as any, { system: true });
    return { message: `Created the task “${title}”`, result: { task_id: t.id } };
  }

  // ---- Customer information ------------------------------------------------------------------------------------------------------

  private async companyId(x: X): Promise<string> {
    let id = x.record.company_id ?? null;
    if (!id && x.record.contact_id) id = (await this.q(x).query(`SELECT company_id FROM contacts WHERE id = $1`, [x.record.contact_id])).rows[0]?.company_id ?? null;
    if (!id) fail(`The ${WHAT[x.entity]} has no company`);
    return id;
  }
  private pick(x: X, group: 'contact' | 'company' | 'details') {
    const fields = (x.s.fields && typeof x.s.fields === 'object' ? x.s.fields : {}) as Record<string, unknown>;
    const allowed = FIELDS[group].map((f) => f.key);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(fields)) {
      if (k.startsWith('custom.') && group !== 'details') ((out.custom ??= {}) as Record<string, unknown>)[k.slice(7)] = v;
      else if (allowed.includes(k)) out[k] = v === '' ? null : v;
      else fail(`“${k}” cannot be changed by a rule`);
    }
    if (!Object.keys(out).length) fail('Choose at least one field');
    return out;
  }

  async r_modify_contact(x: X): Promise<Outcome> {
    const contact = x.record.contact_id;
    if (!contact) fail(`The ${WHAT[x.entity]} has no contact`);
    const patch = this.pick(x, 'contact');
    if (x.test) return { message: `Would change the contact's ${Object.keys(patch).join(', ')}` };
    const r = await this.contacts.updateContact(x.tenantId, contact, patch, x.userId);
    if (!r) fail('The contact was not found');
    return { message: 'Changed the contact' };
  }

  async r_modify_company(x: X): Promise<Outcome> {
    const id = await this.companyId(x);
    const patch = this.pick(x, 'company');
    if (x.test) return { message: `Would change the company's ${Object.keys(patch).join(', ')}` };
    const r = await this.companies.updateCompany(x.tenantId, id, patch, x.userId);
    if (!r) fail('The company was not found');
    return { message: 'Changed the company' };
  }

  async r_modify_details(x: X): Promise<Outcome> {
    const id = await this.companyId(x);
    const patch = this.pick(x, 'details');
    if (x.test) return { message: `Would change the company details: ${Object.keys(patch).join(', ')}` };
    const r = await this.companies.updateCompany(x.tenantId, id, patch, x.userId);
    if (!r) fail('The company was not found');
    return { message: 'Changed the company details' };
  }

  async r_get_details(x: X): Promise<Outcome> {
    const id = await this.companyId(x);
    const c = (await this.q(x).query(`SELECT gstin, pan, state_code, billing_address, shipping_address FROM companies WHERE id = $1`, [id])).rows[0];
    if (!c) fail('The company was not found');
    return { message: `Read the company details${c.gstin ? ` (GSTIN ${c.gstin})` : ''}`, result: c };
  }

  async r_add_to_exceptions(x: X): Promise<Outcome> {
    const contact = x.record.contact_id ? (await this.q(x).query(`SELECT phone, email FROM contacts WHERE id = $1`, [x.record.contact_id])).rows[0] : null;
    const lines = [x.record.phone ?? contact?.phone, x.record.email ?? contact?.email].filter((v): v is string => typeof v === 'string' && !!v.trim());
    if (!lines.length) fail('The record has no phone number or email');
    if (x.test) return { message: `Would add ${lines.join(', ')} to the exceptions` };
    await this.exceptions.add(this.ctx(x), { text: lines.join('\n'), comment: x.s.comment || `Added by automation from ${WHAT[x.entity]} “${String(x.record.name ?? '').slice(0, 80)}”` });
    // The record itself stays (decision 3).
    return { message: `Added ${lines.join(', ')} to the exceptions; the record stays` };
  }

  // ---- Products ------------------------------------------------------------------------------------------------------------------

  private async lines(x: X, entity: AutoEntity, id: string) {
    if (entity === 'deal') return (await this.q(x).query(`SELECT id, product_id, name, quantity, unit_price_in_paise, tax_rate AS gst_rate, line_total_in_paise FROM record_products WHERE deal_id = $1 ORDER BY position`, [id])).rows;
    return (await this.q(x).query(`SELECT id, product_id, description AS name, quantity, unit_price_in_paise, gst_rate, line_total_in_paise FROM invoice_line_items WHERE invoice_id = $1 ORDER BY position`, [id])).rows;
  }
  private async addLine(x: X, entity: AutoEntity, id: string, line: { product_id?: string | null; name?: string; quantity: number; price?: number | null; gst_rate?: number }, copy = false) {
    if (entity === 'deal') {
      await this.products.addLine(this.ctx(x), 'deals', id, { product_id: line.product_id ?? undefined, name: line.name, quantity: line.quantity, ...(line.price != null ? { unit_price_in_paise: line.price } : {}), ...(line.gst_rate != null ? { tax_rate: line.gst_rate } : {}) }, copy);
    } else {
      await this.invoices.addLineItem(x.tenantId, id, { product_id: line.product_id ?? undefined, description: line.name, quantity: line.quantity, ...(line.price != null ? { unit_price_in_paise: line.price } : {}), ...(line.gst_rate != null ? { gst_rate: line.gst_rate } : {}) }, copy);
    }
  }

  async r_add_product(x: X): Promise<Outcome> {
    const product = String(x.s.product_id ?? '');
    if (!UUID.test(product)) fail('Choose a product');
    const p = (await this.q(x).query(`SELECT name FROM products WHERE id = $1`, [product])).rows[0];
    if (!p) fail('That product does not exist');
    const quantity = Number(x.s.quantity ?? 1) || 1;
    const price = x.s.price === undefined || x.s.price === null || x.s.price === '' ? null : Number(x.s.price);
    if (x.test) return { message: `Would add ${quantity} × ${p.name}` };
    await this.addLine(x, x.entity, x.recordId, { product_id: product, quantity, price });
    return { message: `Added ${quantity} × ${p.name}` };
  }

  async r_copy_products(x: X): Promise<Outcome> {
    const from = await this.lines(x, x.entity, x.recordId);
    if (!from.length) return { message: 'There are no product items to copy', skipped: true };
    let target: { entity: AutoEntity; id: string } | null = null;
    if (x.s.to === 'record') {
      const id = String(x.s.record_id ?? '');
      if (!UUID.test(id)) fail('Choose the record (from an earlier rule)');
      const isDeal = (await this.q(x).query(`SELECT 1 FROM deals WHERE id = $1`, [id])).rows.length > 0;
      const inv = isDeal ? null : (await this.q(x).query(`SELECT invoice_type FROM invoices WHERE id = $1`, [id])).rows[0];
      if (!isDeal && !inv) fail('That record was not found');
      target = { entity: isDeal ? 'deal' : inv.invoice_type, id };
    } else if (x.s.to === 'quote') {
      const deal = this.dealOrLinked(x);
      const q = deal ? (await this.q(x).query(`SELECT id FROM invoices WHERE deal_id = $1 AND invoice_type = 'quote' AND id <> $2 ORDER BY created_at DESC LIMIT 1`, [deal, x.recordId])).rows[0] : null;
      if (!q) fail('The deal has no quote');
      target = { entity: 'quote', id: q.id };
    } else {
      const deal = x.entity === 'deal' ? null : x.record.deal_id;
      if (!deal) fail(x.entity === 'deal' ? 'Choose where to copy the items' : `The ${WHAT[x.entity]} has no deal`);
      target = { entity: 'deal', id: deal };
    }
    if (target!.id === x.recordId) fail('Copy the items to another record');
    if (x.test) return { message: `Would ${x.s.mode === 'move' ? 'move' : 'copy'} ${from.length} product items` };
    for (const l of from) await this.addLine(x, target!.entity, target!.id, { product_id: l.product_id, name: l.name, quantity: Number(l.quantity), price: Number(l.unit_price_in_paise), gst_rate: Number(l.gst_rate) }, true);
    if (x.s.mode === 'move') await this.removeLines(x, from.map((l) => l.id));
    return { message: `${x.s.mode === 'move' ? 'Moved' : 'Copied'} ${from.length} product items`, result: { record_id: target!.id } };
  }

  private async removeLines(x: X, ids: string[]) {
    for (const id of ids) {
      if (x.entity === 'deal') await this.products.removeLine(this.ctx(x), 'deals', x.recordId, id);
      else await this.invoices.deleteLineItem(x.tenantId, x.recordId, id);
    }
  }

  async r_get_product_info(x: X): Promise<Outcome> {
    const l = await this.lines(x, x.entity, x.recordId);
    const total = l.reduce((s, r) => s + Number(r.line_total_in_paise ?? 0), 0);
    return { message: `${l.length} product item${l.length === 1 ? '' : 's'}`, result: { count: l.length, total, names: l.map((r) => r.name).join(', ') } };
  }

  async r_delete_products(x: X): Promise<Outcome> {
    const only = x.s.product_id ? String(x.s.product_id) : null;
    const l = (await this.lines(x, x.entity, x.recordId)).filter((r) => !only || r.product_id === only);
    if (x.test) return { message: `Would delete ${l.length} product items` };
    await this.removeLines(x, l.map((r) => r.id));
    return { message: `Deleted ${l.length} product item${l.length === 1 ? '' : 's'}` };
  }

  // ---- Paperwork -----------------------------------------------------------------------------------------------------------------

  async r_create_document(x: X): Promise<Outcome> {
    const key = text(x.s.template_key, 'The template', 60);
    if (x.test) {
      await this.documents.template(this.ctx(x), key);
      return { message: 'Would make the document' };
    }
    // The PDF is made before the rule finishes, with the company's stamp and signature as the template says.
    const doc = await this.documents.save(this.ctx(x), { record_type: x.entity, record_id: x.recordId, template_key: key });
    let link: string | null = null;
    if (x.s.public_link === true) link = (await this.documents.setLink(this.ctx(x), doc.id, true)).link_token;
    return { message: 'Made the document', result: { document_id: doc.id, public_link: link ? publicDocumentLink(link) : null } };
  }

  // ---- Flow and data -------------------------------------------------------------------------------------------------------------

  async r_pause(_x: X): Promise<Outcome> {
    return { message: 'Paused' };
  }

  async r_get_crm_data(x: X): Promise<Outcome> {
    const what = String(x.s.entity ?? 'deal');
    const table = ({ lead: 'leads', deal: 'deals', contact: 'contacts', company: 'companies' } as Record<string, string>)[what];
    if (!table) fail('Choose leads, deals, contacts or companies');
    const field = String(x.s.field ?? '').trim();
    const params: unknown[] = [];
    let where = 'true';
    if (field) {
      if (!/^[a-z_]{1,40}$/.test(field)) fail('That field cannot be read');
      const ok = (await this.q(x).query(`SELECT 1 FROM information_schema.columns WHERE table_name = $1 AND column_name = $2`, [table, field])).rows.length;
      if (!ok) fail(`${what}s have no field “${field}”`);
      params.push(String(x.s.value ?? ''));
      where = `${field}::text = $1`;
    }
    // In ₹, so records in different currencies add up (CRM-42).
    const today = `(now() AT TIME ZONE 'Asia/Kolkata')::date`;
    const sum = what === 'deal' ? 'COALESCE(sum(crm_deal_inr(value, currency, status, status_updated_at)), 0)::bigint' : what === 'lead' ? `COALESCE(sum(crm_to_inr(expected_value, currency, ${today})), 0)::bigint` : '0';
    const r = (await this.q(x).query(`SELECT count(*)::int AS count, ${sum} AS total_value FROM ${table} WHERE ${where}`, params)).rows[0];
    return { message: `${r.count} ${what}${r.count === 1 ? '' : 's'}`, result: r };
  }

  async r_get_item_info(x: X): Promise<Outcome> {
    const what = String(x.s.entity ?? 'contact');
    const table = ({ lead: 'leads', deal: 'deals', contact: 'contacts', company: 'companies' } as Record<string, string>)[what];
    if (!table) fail('Choose a lead, deal, contact or company');
    const field = String(x.s.field ?? '').trim();
    if (!/^[a-z_]{1,40}$/.test(field)) fail('Choose the field to match');
    const ok = (await this.q(x).query(`SELECT 1 FROM information_schema.columns WHERE table_name = $1 AND column_name = $2`, [table, field])).rows.length;
    if (!ok) fail(`${what}s have no field “${field}”`);
    const name = what === 'contact' ? `trim(first_name || ' ' || COALESCE(last_name, ''))` : 'name';
    const r = (await this.q(x).query(`SELECT id, ${name} AS name, owner_id FROM ${table} WHERE ${field}::text = $1 ORDER BY created_at LIMIT 1`, [String(x.s.value ?? '')])).rows[0];
    if (!r) return { message: `No ${what} matched`, result: { id: null, name: null, owner_id: null } };
    return { message: `Found the ${what} “${r.name}”`, result: r };
  }

  /** What was billed and paid: on an invoice, or on all invoices of a deal. Cancelled ones do not count. */
  async r_get_payment_info(x: X): Promise<Outcome> {
    const mine = x.entity === 'deal' ? 'i.deal_id' : 'i.id';
    const where = `${mine} = $1 AND i.invoice_type = 'invoice' AND i.deleted_at IS NULL AND i.status <> 'cancelled'`;
    const t = (await this.q(x).query(
      `SELECT count(*)::int AS n, COALESCE(sum(i.total_in_paise), 0)::bigint AS total, COALESCE(sum(i.paid_amount_in_paise), 0)::bigint AS paid,
              COALESCE(sum(greatest(i.total_in_paise - i.paid_amount_in_paise, 0)), 0)::bigint AS owed FROM invoices i WHERE ${where}`, [x.recordId])).rows[0];
    const last = (await this.q(x).query(`SELECT p.paid_at, p.payment_method FROM invoice_payments p JOIN invoices i ON i.id = p.invoice_id WHERE ${where} ORDER BY p.paid_at DESC, p.created_at DESC LIMIT 1`, [x.recordId])).rows[0];
    const result = { amount_total: Number(t.total), amount_paid: Number(t.paid), amount_left: Number(t.owed), last_paid_on: last ? dayInIndia(last.paid_at) : null, last_method: last?.payment_method ?? null };
    return { message: t.n ? `Paid ${inr(t.paid)} of ${inr(t.total)}` : 'No invoice yet', result };
  }

  async r_get_task_info(x: X): Promise<Outcome> {
    const r = (await this.q(x).query(
      `SELECT t.id, t.title, t.status, t.deadline, t.completed_at, (SELECT COALESCE(m.full_name, m.email) FROM tenant_members() m WHERE m.id = t.responsible_id) AS responsible
         FROM tasks t WHERE t.related_type = $1 AND t.related_id = $2 ORDER BY t.created_at ${x.s.which === 'first' ? 'ASC' : 'DESC'}, t.number ${x.s.which === 'first' ? 'ASC' : 'DESC'} LIMIT 1`,
      [x.entity === 'quote' ? 'invoice' : x.entity, x.recordId])).rows[0];
    if (!r) return { message: 'No task on this record', result: { id: null, title: null, status: null, responsible: null, deadline: null, finished_on: null } };
    return {
      message: `Read the task “${r.title}”`,
      result: { id: r.id, title: r.title, status: String(r.status).replace(/_/g, ' '), responsible: r.responsible, deadline: r.deadline ? dayInIndia(r.deadline) : null, finished_on: r.completed_at ? dayInIndia(r.completed_at) : null },
    };
  }

  async r_get_employee_info(x: X): Promise<Outcome> {
    const id = await this.person(x, x.s.person, x.record.owner_id ?? null, 'employee');
    const r = (await this.q(x).query(`SELECT id, COALESCE(full_name, email) AS name, email, role FROM tenant_members() WHERE id = $1`, [id])).rows[0];
    if (!r) fail('The employee was not found');
    return { message: `Read the details of ${r.name}`, result: r };
  }

  r_generate_code(x: X): Promise<Outcome> {
    const n = Number(x.s.length ?? 6);
    if (!Number.isInteger(n) || n < 4 || n > 20) fail('The length must be a whole number from 4 to 20');
    // No 0, O, 1 and I among letters: they are mixed up when a code is read out.
    const signs = x.s.signs === 'mixed' ? '23456789ABCDEFGHJKLMNPQRSTUVWXYZ' : '0123456789';
    const code = Array.from({ length: n }, () => signs[randomInt(signs.length)]).join('');
    return Promise.resolve({ message: `Made the code ${code}`, result: { code } });
  }

  // ---- Variables (CRM-44) ----------------------------------------------------------------------------------------------------------

  /** Sets a variable to a typed value, a field, a constant or another variable. */
  r_edit_variable(x: X): Promise<Outcome> {
    return this.changeVariable(x, async (c, target) => {
      const raw = (x.raw ?? x.s).value;
      const given = [];
      for (const v of Array.isArray(raw) ? raw : [raw]) given.push(await this.valueFor(x, c, target.type, v));
      const flat = given.flat().filter((v) => v !== null && v !== undefined && v !== '');
      return { value: cleanValue(target.type, target.multiple, target.multiple ? flat : flat.length > 1 ? flat : flat[0]) };
    });
  }

  /** Works out first (+ − × ÷) second and keeps the result in a variable. Amounts count in rupees, so “deal value + 500” adds ₹500. */
  r_math(x: X): Promise<Outcome> {
    return this.changeVariable(x, async (c, target) => {
      if (!NUMERIC.includes(target.type) || target.multiple) fail(`“${target.name}” does not hold one number`);
      const s = x.raw ?? x.s;
      const a = await this.operand(x, c, s.first);
      const b = await this.operand(x, c, s.second);
      if (s.op === 'divide' && b.n === 0) fail(`Cannot divide by zero${b.what ? `: ${b.what} is 0` : ''}. “${target.name}” stays as it was.`);
      const r = s.op === 'subtract' ? a.n - b.n : s.op === 'multiply' ? a.n * b.n : s.op === 'divide' ? a.n / b.n : a.n + b.n;
      if (!Number.isFinite(r) || Math.abs(r) > 1e13) fail('The result is too large');
      const sign = ({ subtract: '−', multiply: '×', divide: '÷' } as Record<string, string>)[s.op] ?? '+';
      const show = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 6 });
      // Six decimals: enough for a rate, and 0.1 + 0.2 is 0.3.
      const value = target.type === 'money' ? Math.round(Number((r * 100).toFixed(6))) : target.type === 'integer' ? Math.round(Number(r.toFixed(6))) : Number(r.toFixed(6));
      return { value, how: `${show(a.n)} ${sign} ${show(b.n)}` };
    });
  }

  /**
   * Changes one variable. The row is held from before anything is read until the new value is written, so two rules adding to the same
   * variable at the same moment both count. Whoever the rule acts as may lack the right to manage automation: the rule itself was set up by
   * someone who has it, so the write is the company's. Constants never change here, nor in the database (190).
   */
  private async changeVariable(x: X, work: (c: Q, target: CompanyValue) => Promise<{ value: unknown; how?: string }>): Promise<Outcome> {
    const id = String((x.raw ?? x.s).variable_id ?? '');
    if (!UUID.test(id)) fail('Choose the variable');
    return this.db.transaction(async (c) => {
      const row = (await c.query(`SELECT ${VALUE_COLS} FROM automation_values WHERE id = $1${x.test ? '' : ' FOR UPDATE'}`, [id])).rows[0] as CompanyValue | undefined;
      if (!row) return fail('The variable was deleted');
      if (row.kind !== 'variable') fail(`“${row.name}” is a constant: it is changed only by hand`);
      if (!usableIn(row, x.entity, x.record.record_type_id ?? null)) fail(`“${row.name}” cannot be used on this kind of record`);
      let made: { value: unknown; how?: string };
      try {
        made = await work(c, x.overlay?.has(row.id) ? { ...row, value: x.overlay.get(row.id) } : row);
      } catch (err) {
        throw err instanceof BadRequestException ? err : new BadRequestException(`“${row.name}”: ${err instanceof Error ? err.message : String(err)}`);
      }
      const words = sayValue({ type: row.type, value: made.value }, await peopleIn(c, [{ type: row.type, value: made.value }]));
      const result = { new_value: Array.isArray(made.value) || !['number', 'integer', 'bool'].includes(row.type) ? words : made.value };
      const what = `“${row.name}” ${words ? `to ${words}` : 'to nothing'}${made.how ? ` (${made.how})` : ''}`;
      if (x.test) {
        x.overlay?.set(row.id, made.value);
        return { message: `Would set ${what}`, result };
      }
      await c.query(`UPDATE automation_values SET value = $2::jsonb, updated_by = $3, updated_at = now() WHERE id = $1 AND kind = 'variable'`, [id, JSON.stringify(made.value ?? null), x.userId]);
      return { message: `Set ${what}`, result };
    }, { tenantId: x.tenantId, userId: x.userId, system: true });
  }

  /** What a placeholder reads now, with its type: a variable from the database (not from when the rule was prepared), the rest from the record. */
  private async read(x: X, c: Q, token: string): Promise<{ v: unknown; type: ValueType | 'text' | null; what: string }> {
    const path = /^\{\{\s*([a-z_]+(?:\.[A-Za-z0-9_-]+)*)\s*\}\}$/.exec(token.trim())?.[1] ?? '';
    const [head, key] = path.split('.');
    if (head === 'variable' || head === 'constant') {
      const typeId = x.record.record_type_id ?? null;
      const row = (await c.query(`SELECT ${VALUE_COLS} FROM automation_values WHERE id::text = $1 AND kind = $2`, [String(key).toLowerCase(), head])).rows[0] as CompanyValue | undefined;
      if (!row || !usableIn(row, x.entity, typeId)) return fail(`A ${head} it reads was deleted`);
      return { v: x.overlay?.has(row.id) ? x.overlay.get(row.id) : row.value, type: row.type, what: `“${row.name}”` };
    }
    const v = x.scope ? lookup(x.scope, path) : head === 'record' ? lookup({ record: x.record, result: {}, today: '' }, path) : null;
    if (head === 'record') {
      const custom = path.startsWith('record.custom.') ? (await c.query(`SELECT label, type FROM custom_fields WHERE code = $1`, [path.slice(14)])).rows[0] : null;
      const f = custom ?? FIELDS[x.entity].find((o) => o.key === key);
      return { v, type: (f?.type === 'boolean' ? 'bool' : f?.type) ?? null, what: `“${(f?.label as string | undefined) ?? key}”` };
    }
    // An earlier rule's amount: the known ones are kept in paise. A new value of an amount comes in words.
    const last = path.split('.').pop()!;
    if (typeof v === 'string' && v.startsWith('₹')) return { v: Math.round(Number(v.replace(/[₹,]/g, '')) * 100), type: 'money', what: 'the earlier result' };
    return { v, type: MONEY.has(last) || (head === 'result' && last === 'total') ? 'money' : null, what: head === 'result' ? 'the earlier result' : path.replace(/[._]/g, ' ') };
  }

  /** A number for "Math operations", in rupees when it is an amount. */
  private async operand(x: X, c: Q, raw: unknown): Promise<{ n: number; what: string }> {
    if (typeof raw !== 'string' || !raw.includes('{{')) {
      const n = raw === null || raw === undefined || raw === '' ? NaN : Number(raw);
      if (!Number.isFinite(n)) fail('Give both numbers');
      return { n, what: '' };
    }
    const { v, type, what } = await this.read(x, c, raw);
    if (v === null || v === undefined || v === '') fail(`${what} is empty, so there is nothing to work out`);
    if (Array.isArray(v)) fail(`${what} holds a list, not one number`);
    const n = Number(v);
    if ((type && !NUMERIC.includes(type as ValueType)) || typeof v === 'boolean' || !Number.isFinite(n)) fail(`${what} is not a number`);
    return { n: type === 'money' ? n / 100 : n, what };
  }

  /** A value for a variable of this type: typed in, or read, with rupees and paise put right between a number and an amount. */
  private async valueFor(x: X, c: Q, type: ValueType, raw: unknown): Promise<unknown> {
    if (typeof raw !== 'string' || !raw.includes('{{')) return raw;
    if (!/^\{\{[^{}]*\}\}$/.test(raw.trim())) {
      // Words around it: the whole reads as text.
      return x.scope ? fillText(raw, { ...x.scope, ...(await valuesFor(c, raw, x.entity, x.record.record_type_id ?? null, x.overlay)) }) : raw;
    }
    const got = await this.read(x, c, raw);
    if (got.v === null || got.v === undefined || got.v === '') return null;
    if (type === 'text' && got.type !== 'text' && x.scope) return fillText(raw.trim(), { ...x.scope, ...(await valuesFor(c, raw, x.entity, x.record.record_type_id ?? null, x.overlay)) });
    const from = got.type && NUMERIC.includes(got.type as ValueType) ? got.type : null;
    if (NUMERIC.includes(type) && got.type && !from) fail(`${got.what} is not a number, and the variable holds ${TYPE_NAME[type].toLowerCase()}`);
    const change = (v: unknown) => (from === 'money' && type !== 'money' ? Number(v) / 100 : from && from !== 'money' && type === 'money' ? Number(v) * 100 : v);
    return Array.isArray(got.v) ? got.v.map(change) : change(got.v);
  }

  // ---- Custom record types (CRM-47) -----------------------------------------------------------------------------------------------

  /** The chosen type, or fails: used by every spa_* rule below. */
  private async recordType(x: X, raw: unknown) {
    const id = String(raw ?? '');
    if (!UUID.test(id)) fail('Choose a record type');
    try {
      return await this.recordTypes.get(this.ctx(x), id, false);
    } catch {
      return fail('That record type no longer exists');
    }
  }

  async r_spa_create(x: X): Promise<Outcome> {
    const type = await this.recordType(x, x.s.record_type);
    const title = text(x.s.name || x.record.name, 'The title', 200);
    const owner = await this.person(x, x.s.owner, x.record.owner_id ?? x.userId, 'owner');
    const link = x.s.link_client !== false;
    // The picker names custom fields "custom.<code>", as it does everywhere; the title has its own setting.
    const custom = Object.fromEntries(Object.entries((x.s.fields && typeof x.s.fields === 'object' ? x.s.fields : {}) as Record<string, unknown>).filter(([k]) => k !== 'title').map(([k, v]) => [k.replace(/^custom\./, ''), v]));
    if (x.test) return { message: `Would add the ${type.name.toLowerCase()} “${title}”` };
    const links = link
      ? [...(x.record.contact_id && type.link_contacts ? [{ kind: 'contact', id: x.record.contact_id }] : []), ...(x.record.company_id && type.link_companies ? [{ kind: 'company', id: x.record.company_id }] : [])]
      : [];
    const item = await this.items.create(this.ctx(x), type.id, { title, owner_id: owner, custom, links });
    return { message: `Added the ${type.name.toLowerCase()} “${title}”`, result: { id: (item as { id: string }).id } };
  }

  private async itemId(x: X, raw: unknown): Promise<string> {
    const id = String(raw ?? '');
    if (!UUID.test(id)) fail('Choose the item (an item made by an earlier rule, or linked to this record)');
    return id;
  }

  async r_spa_edit(x: X): Promise<Outcome> {
    const id = await this.itemId(x, x.s.item_id);
    const fields = (x.s.fields && typeof x.s.fields === 'object' ? x.s.fields : {}) as Record<string, unknown>;
    const patch: { title?: string; custom?: Record<string, unknown> } = {};
    const custom: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(fields)) {
      if (k.startsWith('custom.')) custom[k.slice(7)] = v;
      else if (k === 'title') patch.title = String(v);
      else fail(`“${k}” cannot be changed by a rule`);
    }
    if (Object.keys(custom).length) patch.custom = custom;
    if (!Object.keys(patch).length) fail('Choose at least one field');
    if (x.test) return { message: 'Would change the item' };
    await this.items.updateFields(this.ctx(x), id, patch);
    return { message: 'Changed the item' };
  }

  async r_spa_get(x: X): Promise<Outcome> {
    const type = await this.recordType(x, x.s.record_type);
    const field = String(x.s.field ?? '').trim().replace(/^custom\./, '');
    if (!field) fail('Choose the field to match');
    const value = String(x.s.value ?? '');
    const col = field === 'title' ? 'i.title' : field === 'owner_id' ? 'i.owner_id' : `i.custom->>'${field.replace(/[^a-z0-9_]/gi, '')}'`;
    const r = (await this.q(x).query(`SELECT i.id, i.title AS name, i.owner_id FROM crm_items i WHERE i.record_type_id = $1 AND ${col}::text = $2 ORDER BY i.created_at LIMIT 1`, [type.id, value])).rows[0];
    if (!r) return { message: `No ${type.name.toLowerCase()} matched`, result: { id: null, name: null, owner_id: null } };
    return { message: `Found the ${type.name.toLowerCase()} “${r.name}”`, result: r };
  }

  async r_spa_delete(x: X): Promise<Outcome> {
    const id = await this.itemId(x, x.s.item_id);
    if (x.test) return { message: 'Would move it to the recycle bin' };
    await this.items.remove(this.ctx(x), id);
    return { message: 'Moved it to the recycle bin' };
  }
}

/** Providers the provider-bound rules will use. Today none is set up, so these say so. */
export interface Sender {
  send(to: string, body: string): Promise<void>;
}
export class NoProvider implements Sender {
  send(): Promise<void> {
    return Promise.reject(new Error('No provider is set up'));
  }
}

export { loadRecord };
