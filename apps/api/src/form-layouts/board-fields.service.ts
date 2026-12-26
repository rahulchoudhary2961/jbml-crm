import { BadRequestException, Injectable } from '@nestjs/common';
import { hasRight, requireRight } from '../common/access.js';
import { canSee, CustomFieldsService, type AnyEntity } from '../custom-fields/custom-fields.service.js';
import { DatabaseService } from '../database/database.service.js';

type Who = { tenantId: string; userId: string };
type Lists = { quick: string[] | null; card: string[] | null };
type Kind = keyof Lists;

/**
 * The standard fields a board's quick form can ask for and its cards can show. A record's name is always there and is not listed.
 * Quotes and invoices have no quick form: they need a customer and items, so their board opens the full form.
 */
export const BOARD_FIELDS: Record<'lead' | 'deal' | 'quote' | 'invoice' | 'item', { quick: readonly string[]; card: readonly string[] }> = {
  lead: {
    quick: ['phone', 'email', 'company_name', 'title', 'city', 'source', 'expected_value', 'gstin', 'owner_id', 'notes'],
    card: ['company_name', 'phone', 'email', 'title', 'city', 'source', 'expected_value', 'gstin', 'owner_id', 'next_deadline', 'last_activity_at', 'created_at', 'notes', 'utm_campaign'],
  },
  deal: {
    quick: ['value', 'contact_id', 'company_id', 'expected_close_date', 'start_date', 'source', 'deal_type', 'owner_id', 'description'],
    card: ['contact_id', 'company_id', 'contact_phone', 'contact_email', 'value', 'win_probability', 'expected_close_date', 'start_date', 'source', 'deal_type', 'owner_id', 'next_deadline', 'created_at', 'description'],
  },
  quote: { quick: [], card: ['bill_to_name', 'total_in_paise', 'invoice_date', 'due_date', 'owner_id', 'created_at'] },
  invoice: { quick: [], card: ['bill_to_name', 'total_in_paise', 'paid_amount_in_paise', 'due_in_paise', 'invoice_date', 'due_date', 'owner_id', 'created_at'] },
  item: { quick: ['amount_in_paise', 'owner_id'], card: ['owner_id', 'amount_in_paise', 'created_at', 'updated_at'] },
};
const TYPE_ENTITY = /^type:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const KINDS: Kind[] = ['quick', 'card'];

/** Which fields the boards' quick forms and cards show (CRM-03, CRM-06, ADM-13): the person's choice, else the company's, else the built-in set. */
@Injectable()
export class BoardFieldsService {
  constructor(private db: DatabaseService, private cf: CustomFieldsService) {}

  private entity(v: unknown): AnyEntity {
    if (typeof v !== 'string' || !(TYPE_ENTITY.test(v) || (v !== 'item' && Object.hasOwn(BOARD_FIELDS, v)))) throw new BadRequestException('Choose leads, deals, quotes, invoices or a record type');
    return v as AnyEntity;
  }
  private fields(entity: AnyEntity) {
    return BOARD_FIELDS[(entity.startsWith('type:') ? 'item' : entity) as keyof typeof BOARD_FIELDS];
  }

  async get(ctx: Who, entityRaw: unknown) {
    const entity = this.entity(entityRaw);
    const rows = (await this.db.query(`SELECT user_id, quick, card FROM crm_board_fields WHERE entity = $1`, [entity], ctx)).rows as (Lists & { user_id: string | null })[];
    const only = (r?: Lists): Lists => ({ quick: r?.quick ?? null, card: r?.card ?? null });
    const mine = only(rows.find((r) => r.user_id === ctx.userId));
    const standard = only(rows.find((r) => r.user_id === null));
    return {
      quick: mine.quick ?? standard.quick,
      card: mine.card ?? standard.card,
      mine,
      standard,
      fields: this.fields(entity),
      can_own: await hasRight(this.db, ctx, 'own_layout'),
      can_standard: await hasRight(this.db, ctx, 'layout'),
    };
  }

  /** Keeps the lists sent, for the person or for everyone; null goes back to the next one down. A list left out stays as it is. */
  async save(ctx: Who, scope: 'me' | 'standard', body: { entity?: unknown; quick?: unknown; card?: unknown }) {
    const entity = this.entity(body?.entity);
    await requireRight(this.db, ctx, scope === 'me' ? 'own_layout' : 'layout', scope === 'me' ? 'arrange your own forms' : 'change the fields for everyone');
    const custom = (await this.cf.defs(ctx.tenantId, entity)).filter((d) => canSee(d, ctx.userId)).map((d) => d.code);
    const clean = (kind: Kind): string[] | null => {
      const v = body[kind];
      if (v === null) return null;
      if (!Array.isArray(v)) throw new BadRequestException('Send the fields as a list');
      const known = new Set<string>([...this.fields(entity)[kind], ...custom]);
      if (v.some((k) => typeof k !== 'string' || !known.has(k))) throw new BadRequestException('One of the fields no longer exists. Reload and try again');
      return [...new Set(v as string[])];
    };
    const sent = KINDS.filter((k) => body?.[k] !== undefined);
    if (!sent.length) throw new BadRequestException('Choose the fields');
    const lists = Object.fromEntries(sent.map((k) => [k, clean(k)])) as Partial<Lists>;
    const cols = sent.join(', ');
    await this.db.query(
      `INSERT INTO crm_board_fields (tenant_id, user_id, entity, ${cols}) VALUES ($1, $2, $3, ${sent.map((_, i) => `$${i + 4}`).join(', ')})
       ON CONFLICT (tenant_id, entity, COALESCE(user_id, '00000000-0000-0000-0000-000000000000'::uuid))
       DO UPDATE SET ${sent.map((k) => `${k} = EXCLUDED.${k}`).join(', ')}, updated_at = now()`,
      [ctx.tenantId, scope === 'me' ? ctx.userId : null, entity, ...sent.map((k) => lists[k])],
      ctx
    );
    return this.get(ctx, entity);
  }
}
