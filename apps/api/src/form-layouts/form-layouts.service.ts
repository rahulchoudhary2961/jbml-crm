import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';

/** The standard fields of each form a layout can place, and the ones that always show (a record cannot be saved without its name). */
export const FORM_FIELDS = {
  lead: {
    keys: ['salutation', 'first_name', 'last_name', 'status', 'client', 'phones', 'emails', 'company_name', 'title', 'address', 'city', 'website', 'source', 'source_description', 'gstin', 'expected_value', 'owner', 'notes', 'visible_to_all'],
    locked: ['first_name'],
  },
  contact: {
    keys: ['salutation', 'contact_type', 'first_name', 'last_name', 'company_id', 'title', 'phones', 'emails', 'source', 'source_description', 'billing_address', 'shipping_address', 'visible_to_all'],
    locked: ['first_name'],
  },
  company: {
    keys: ['name', 'gstin', 'pan', 'company_type', 'industry', 'company_size', 'phones', 'emails', 'website', 'employee_count', 'billing_address', 'shipping_address'],
    locked: ['name'],
  },
  deal: {
    keys: ['name', 'value', 'win_probability', 'start_date', 'expected_close_date', 'contact_id', 'company_id', 'source', 'deal_type', 'owner', 'description'],
    locked: ['name'],
  },
  // A quote's and an invoice's own details. Its items and totals are not fields: they stay where they are on the form.
  quote: {
    keys: ['contact_id', 'place_of_supply', 'invoice_date', 'due_date', 'notes', 'terms_conditions'],
    locked: ['contact_id', 'invoice_date'],
  },
  invoice: {
    keys: ['contact_id', 'place_of_supply', 'invoice_date', 'due_date', 'notes', 'terms_conditions'],
    locked: ['contact_id', 'invoice_date'],
  },
  product: {
    keys: ['name', 'kind', 'description', 'price', 'gst_rate', 'hsn_sac_code', 'unit', 'sku', 'section_id', 'photo'],
    locked: ['name', 'price', 'gst_rate'],
  },
} as const;
/** How a field that always shows is named, and why it must; every other one is the record's name. */
const LOCKED_TEXT: Record<string, { name: string; why: string }> = {
  contact_id: { name: 'customer', why: 'a quote or an invoice says who it is for' },
  invoice_date: { name: 'date', why: 'a quote or an invoice needs its date' },
  price: { name: 'price', why: 'a product needs a price' },
  gst_rate: { name: 'GST rate', why: 'a product needs its GST rate' },
};
const lockedText = (key: string) => LOCKED_TEXT[key] ?? { name: 'name', why: 'a record needs a name' };
/** The standard fields of an item of a company's own record type (CRM-47); its custom fields are the type's. */
export const ITEM_FORM_FIELDS = { keys: ['title', 'stage', 'owner', 'amount', 'visible_to_all'], locked: ['title'] } as const;
/** The boxes and tabs of each record page that can be hidden and reordered. The record's own details are not one: they always show. */
export const RECORD_BOXES = {
  lead: ['activities', 'automation', 'workflows', 'calls', 'history'],
  deal: ['activities', 'products', 'log', 'timeline', 'contact', 'calls', 'documents', 'linked', 'automation', 'workflows', 'recurring'],
  contact: ['people', 'activities', 'history', 'related', 'linked', 'workflows'],
  company: ['people', 'activities', 'history', 'related', 'linked', 'workflows'],
  quote: ['documents', 'automation', 'workflows', 'activities', 'history'],
  invoice: ['documents', 'automation', 'workflows', 'activities', 'history'],
} as const;
export const ITEM_BOXES = ['timeline', 'activities', 'products', 'automation', 'links'] as const;
type RecordKind = keyof typeof FORM_FIELDS | `type:${string}`;
export type LayoutEntity = RecordKind | `boxes:${string}`;
const BOXES = 'boxes:';
/** The kind of record a layout is about: 'boxes:deal' is about deals. */
const kindOf = (entity: LayoutEntity) => (entity.startsWith(BOXES) ? entity.slice(BOXES.length) : entity) as RecordKind;
const TYPE_ENTITY = /^type:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** The standard fields a layout of this kind of record can place. */
export const fieldsOf = (entity: LayoutEntity): { keys: readonly string[]; locked: readonly string[] } => {
  const kind = kindOf(entity);
  if (entity !== kind) return { keys: TYPE_ENTITY.test(kind) ? ITEM_BOXES : RECORD_BOXES[kind as keyof typeof RECORD_BOXES], locked: [] };
  return TYPE_ENTITY.test(kind) ? ITEM_FORM_FIELDS : FORM_FIELDS[kind as keyof typeof FORM_FIELDS];
};
export type Layout = { sections: { id: string; title: string; fields: string[] }[]; hidden: string[] };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SECTIONS = 12;

type Who = { tenantId: string; userId: string };
/** What a person can switch between: 'standard', 'personal' or a named layout's id. */
export type LayoutOption = { id: string; name: string };

/**
 * Form layouts (ADM-13): sections, shown and hidden fields, and their order, for leads, deals, contacts, companies, quotes and invoices.
 * Which one applies: what the person switched to while it is still open to them, else a named layout given to them (203), else their own
 * (when the company allows it), then the deal's pipeline, then the company's standard, then the built-in arrangement.
 */
@Injectable()
export class FormLayoutsService {
  constructor(private db: DatabaseService) {}

  entity(v: unknown): LayoutEntity {
    const kind = typeof v === 'string' ? kindOf(v as LayoutEntity) : '';
    // A product has a form, but no page with boxes and tabs.
    if (!kind || !(Object.hasOwn(FORM_FIELDS, kind) || TYPE_ENTITY.test(kind)) || v === `${BOXES}product`) throw new BadRequestException('Choose leads, deals, contacts, companies, quotes, invoices, products or a record type');
    return v as LayoutEntity;
  }
  pipeline(entity: LayoutEntity, v: unknown): string | null {
    if (v === undefined || v === null || v === '') return null;
    if (kindOf(entity) !== 'deal') throw new BadRequestException('Only deals have a layout per pipeline');
    if (typeof v !== 'string' || !UUID.test(v)) throw new BadRequestException('That pipeline does not exist');
    return v;
  }

  /** Checks a layout sent by the editor: known fields only, each placed once, required fields never hidden. */
  async clean(tenantId: string, entity: LayoutEntity, raw: unknown): Promise<Layout> {
    if (!raw || typeof raw !== 'object') throw new BadRequestException('Send the layout');
    const { sections, hidden } = raw as { sections?: unknown; hidden?: unknown };
    if (!Array.isArray(sections) || sections.length > MAX_SECTIONS) throw new BadRequestException(`A form can have at most ${MAX_SECTIONS} sections`);
    const custom = (await this.db.query(`SELECT code FROM custom_fields WHERE entity = $1`, [entity], { tenantId })).rows.map((r: { code: string }) => r.code);
    const known = new Set<string>([...fieldsOf(entity).keys, ...custom]);
    const hiddenKeys = [...new Set(Array.isArray(hidden) ? (hidden as unknown[]) : [])] as string[];
    for (const k of hiddenKeys) {
      if (typeof k !== 'string' || !known.has(k)) throw new BadRequestException('One of the fields no longer exists. Reload and try again');
      if ((fieldsOf(entity).locked as readonly string[]).includes(k)) throw new BadRequestException(`The ${lockedText(k).name} field cannot be hidden: ${lockedText(k).why}`);
    }
    const placed = new Set<string>();
    const ids = new Set<string>();
    const out = sections.map((s, i) => {
      const sec = s as { id?: unknown; title?: unknown; fields?: unknown };
      const title = typeof sec?.title === 'string' ? sec.title.trim() : '';
      if (!title || title.length > 60) throw new BadRequestException('Every section needs a name of up to 60 characters');
      const id = typeof sec?.id === 'string' && /^[a-z0-9_-]{1,30}$/.test(sec.id) ? sec.id : `s${i + 1}`;
      if (ids.has(id)) throw new BadRequestException('Two sections share an id');
      ids.add(id);
      const fields = (Array.isArray(sec?.fields) ? (sec.fields as unknown[]) : []).map((f) => {
        if (typeof f !== 'string' || !known.has(f)) throw new BadRequestException('One of the fields no longer exists. Reload and try again');
        return f;
      });
      return { id, title, fields: fields.filter((f) => !placed.has(f) && !hiddenKeys.includes(f) && !!placed.add(f)) };
    });
    // A required field must be somewhere on the form.
    for (const k of fieldsOf(entity).locked) if (!placed.has(k)) throw new BadRequestException(`The ${lockedText(k).name} field must be on the form`);
    return { sections: out, hidden: hiddenKeys };
  }

  /** The layout this person sees for a kind of record, and where it came from. */
  async get(ctx: Who, entityRaw: unknown, pipelineRaw?: unknown, scope: 'effective' | 'standard' | 'me' = 'effective') {
    const entity = this.entity(entityRaw);
    const pipelineId = this.pipeline(entity, pipelineRaw);
    const rows = (
      await this.db.query(
        `SELECT pipeline_id, user_id, layout, allow_personal FROM form_layouts WHERE entity = $1 AND (pipeline_id IS NULL OR pipeline_id = $2)`,
        [entity, pipelineId],
        ctx
      )
    ).rows as { pipeline_id: string | null; user_id: string | null; layout: Layout | null; allow_personal: boolean }[];
    const company = rows.find((r) => !r.user_id && !r.pipeline_id);
    // Whether people arrange their own is one choice for a kind of record: its fields and its boxes alike.
    const allow =
      kindOf(entity) === entity
        ? (company?.allow_personal ?? true)
        : ((await this.db.query(`SELECT allow_personal FROM form_layouts WHERE entity = $1 AND user_id IS NULL AND pipeline_id IS NULL`, [kindOf(entity)], ctx)).rows[0]?.allow_personal ?? true);
    const mine = (pid: string | null) => rows.find((r) => r.user_id === ctx.userId && r.pipeline_id === pid && r.layout);
    const standard = (pid: string | null) => rows.find((r) => !r.user_id && r.pipeline_id === pid && r.layout);
    // The person's own first (this pipeline's, else any), then the pipeline's, then the company's, then the built-in arrangement.
    const personal = allow ? (pipelineId ? (mine(pipelineId) ?? mine(null)) : mine(null)) : undefined;
    // The editor asks for one specific layout: the company's (this pipeline's, else the company-wide one) or the person's own.
    if (scope === 'standard') {
      const row = (pipelineId ? standard(pipelineId) : undefined) ?? standard(null);
      return { layout: row?.layout ?? null, source: row ? (row.pipeline_id ? 'pipeline' : 'standard') : 'default', allow_personal: allow, fields: fieldsOf(entity), options: [] as LayoutOption[], current: 'standard' };
    }
    if (scope === 'me') {
      const row = pipelineId ? (mine(pipelineId) ?? mine(null)) : mine(null);
      return { layout: row?.layout ?? null, source: row ? 'personal' : 'default', allow_personal: allow, fields: fieldsOf(entity), options: [] as LayoutOption[], current: 'personal' };
    }
    const forPipeline = pipelineId ? standard(pipelineId) : undefined;
    const forCompany = standard(null);
    // The layouts given to this person that fit the form, and what they switched to (203).
    // Given by name comes before given to their department (the nearest first), which comes before given to everyone.
    const named = entity.startsWith(BOXES) ? [] : ((await this.db.query(
      `WITH RECURSIVE up AS (
         SELECT d.id, d.parent_id, 1 AS n FROM department_members m JOIN departments d ON d.id = m.department_id WHERE m.user_id = $3
         UNION ALL SELECT d.id, d.parent_id, up.n + 1 FROM up JOIN departments d ON d.id = up.parent_id WHERE up.n < 50)
       SELECT l.id, l.name, l.layout FROM crm_named_layouts l
        CROSS JOIN LATERAL (SELECT CASE
                 WHEN EXISTS (SELECT 1 FROM crm_named_layout_people p WHERE p.layout_id = l.id AND p.user_id = $3) THEN 0
                 ELSE COALESCE((SELECT min(up.n) FROM crm_named_layout_departments g JOIN up ON up.id = g.department_id WHERE g.layout_id = l.id),
                               CASE WHEN l.for_everyone THEN 100 END) END AS rank) r
        WHERE l.entity = $1 AND (l.pipeline_id IS NULL OR l.pipeline_id = $2) AND r.rank IS NOT NULL
        ORDER BY (l.pipeline_id IS NULL), r.rank, l.name, l.id`,
      [entity, pipelineId, ctx.userId], ctx)).rows as { id: string; name: string; layout: Layout | null }[]);
    const options: LayoutOption[] = [{ id: 'standard', name: 'Standard layout' }, ...(personal ? [{ id: 'personal', name: 'My own layout' }] : []), ...named.map((l) => ({ id: l.id, name: l.name }))];
    let current: string | undefined;
    if (options.length > 1) {
      // The choice made for this pipeline, else one made for every pipeline; one that is no longer open to them is passed over.
      const made = (await this.db.query(`SELECT COALESCE(layout_id::text, choice) AS id FROM crm_layout_choices WHERE user_id = $1 AND entity = $2 AND (pipeline_id IS NULL OR pipeline_id = $3) ORDER BY pipeline_id IS NULL`, [ctx.userId, entity, pipelineId], ctx)).rows;
      current = made.find((c) => options.some((o) => o.id === c.id))?.id;
    }
    current ??= named[0]?.id ?? (personal ? 'personal' : 'standard');
    const chosen = named.find((l) => l.id === current);
    if (chosen) return { layout: chosen.layout, source: 'named', allow_personal: allow, fields: fieldsOf(entity), options, current };
    const [row, source] = personal && current === 'personal' ? ([personal, 'personal'] as const) : forPipeline ? ([forPipeline, 'pipeline'] as const) : forCompany ? ([forCompany, 'standard'] as const) : ([undefined, 'default'] as const);
    return { layout: row?.layout ?? null, source, allow_personal: allow, fields: fieldsOf(entity), options, current };
  }

  /** Keeps what a person switched to. The caller has checked that it is open to them. */
  async setChoice(ctx: Who, entity: LayoutEntity, pipelineId: string | null, choice: string) {
    const kind = choice === 'standard' || choice === 'personal' ? choice : 'named';
    await this.db.query(
      `INSERT INTO crm_layout_choices (tenant_id, user_id, entity, pipeline_id, choice, layout_id) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (tenant_id, user_id, entity, COALESCE(pipeline_id, '00000000-0000-0000-0000-000000000000'::uuid)) DO UPDATE SET choice = EXCLUDED.choice, layout_id = EXCLUDED.layout_id, updated_at = now()`,
      [ctx.tenantId, ctx.userId, entity, pipelineId, kind, kind === 'named' ? choice : null], ctx);
  }

  /** The company's layout for a kind of record, or for one deal pipeline. Owner and admins only (the controller checks). */
  async saveStandard(ctx: Who, body: { entity?: unknown; pipeline_id?: unknown; layout?: unknown }) {
    const entity = this.entity(body?.entity);
    const pipelineId = this.pipeline(entity, body?.pipeline_id);
    const layout = await this.clean(ctx.tenantId, entity, body?.layout);
    await this.upsert(ctx, entity, pipelineId, null, layout);
    return this.get(ctx, entity, pipelineId);
  }

  /** The person's own layout, when the company allows it. */
  async savePersonal(ctx: Who, body: { entity?: unknown; pipeline_id?: unknown; layout?: unknown }) {
    const entity = this.entity(body?.entity);
    const pipelineId = this.pipeline(entity, body?.pipeline_id);
    if (!(await this.get(ctx, entity, pipelineId)).allow_personal) throw new ForbiddenException('Your company has switched off personal form layouts');
    const layout = await this.clean(ctx.tenantId, entity, body?.layout);
    await this.upsert(ctx, entity, pipelineId, ctx.userId, layout);
    // What someone has just arranged is what they want to see, also when they were on another layout.
    await this.setChoice(ctx, entity, pipelineId, 'personal');
    return this.get(ctx, entity, pipelineId);
  }

  /** Back to the built-in arrangement: the company's own layout, or the person's. */
  async reset(ctx: Who, entityRaw: unknown, pipelineRaw: unknown, scope: 'standard' | 'me') {
    const entity = this.entity(entityRaw);
    const pipelineId = this.pipeline(entity, pipelineRaw);
    if (scope === 'me') {
      await this.db.query(`DELETE FROM form_layouts WHERE entity = $1 AND user_id = $2 AND pipeline_id IS NOT DISTINCT FROM $3`, [entity, ctx.userId, pipelineId], ctx);
    } else {
      // The row also holds whether people may arrange their own, so it stays with no layout.
      await this.db.query(`UPDATE form_layouts SET layout = NULL, updated_at = now() WHERE entity = $1 AND user_id IS NULL AND pipeline_id IS NOT DISTINCT FROM $2`, [entity, pipelineId], ctx);
    }
    return this.get(ctx, entity, pipelineId);
  }

  /** Whether people in this company may arrange their own forms. */
  async setAllowPersonal(ctx: Who, entityRaw: unknown, allow: unknown) {
    const entity = this.entity(entityRaw);
    if (typeof allow !== 'boolean') throw new BadRequestException('Choose yes or no');
    await this.db.transaction(async (client) => {
      const r = await client.query(`UPDATE form_layouts SET allow_personal = $2, updated_at = now() WHERE entity = $1 AND user_id IS NULL AND pipeline_id IS NULL`, [entity, allow]);
      if (!r.rowCount) await client.query(`INSERT INTO form_layouts (tenant_id, entity, layout, allow_personal) VALUES ($1, $2, NULL, $3)`, [ctx.tenantId, entity, allow]);
    }, ctx);
    return this.get(ctx, entity);
  }

  private async upsert(ctx: Who, entity: LayoutEntity, pipelineId: string | null, userId: string | null, layout: Layout) {
    await this.db.transaction(async (client) => {
      const r = await client.query(
        `UPDATE form_layouts SET layout = $4, updated_at = now() WHERE entity = $1 AND pipeline_id IS NOT DISTINCT FROM $2 AND user_id IS NOT DISTINCT FROM $3`,
        [entity, pipelineId, userId, JSON.stringify(layout)]
      );
      if (!r.rowCount) {
        await client.query(`INSERT INTO form_layouts (tenant_id, entity, pipeline_id, user_id, layout) VALUES ($1, $2, $3, $4, $5)`, [ctx.tenantId, entity, pipelineId, userId, JSON.stringify(layout)]);
      }
    }, ctx);
  }
}
