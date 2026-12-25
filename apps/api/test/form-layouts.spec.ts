import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { FormLayoutsService, FORM_FIELDS } from '../src/form-layouts/form-layouts.service.js';

/** Form layouts (ADM-13): which one applies, what is refused, and that personal layouts stay personal. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Form layouts', () => {
  let admin: Pool;
  let db: DatabaseService;
  let layouts: FormLayoutsService;
  let cf: CustomFieldsService;
  let tenantA: string, tenantB: string, ann: string, ajay: string, bea: string, pipelineA: string, pipelineB: string;
  const stamp = Date.now();
  const A = (userId = ann) => ({ tenantId: tenantA, userId });
  const sec = (id: string, title: string, fields: string[]) => ({ id, title, fields });

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    [tenantA, tenantB] = (await admin.query(`INSERT INTO tenants (name) VALUES ('Layout A'), ('Layout B') RETURNING id`)).rows.map((r) => r.id);
    [ann, ajay, bea] = (
      await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x') RETURNING id`, [`ann.y${stamp}@example.com`, `ajay.y${stamp}@example.com`, `bea.y${stamp}@example.com`])
    ).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $4, 'owner'), ($2, $4, 'member'), ($3, $5, 'owner')`, [ann, ajay, bea, tenantA, tenantB]);
    pipelineA = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenantA])).rows[0].id;
    pipelineB = (await admin.query(`INSERT INTO pipelines (tenant_id, name) VALUES ($1, 'Exports') RETURNING id`, [tenantA])).rows[0].id;
    db = new DatabaseService();
    await db.onModuleInit();
    layouts = new FormLayoutsService(db);
    cf = new CustomFieldsService(db);
  });

  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenantA, tenantB]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3)', [ann, ajay, bea]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('starts with the built-in arrangement and lets people arrange their own', async () => {
    const start = await layouts.get(A(), 'lead');
    expect(start).toMatchObject({ layout: null, source: 'default', allow_personal: true });
    expect(start.fields.locked).toEqual(['first_name']);
  });

  it('saves the company layout, with a custom field in it, and checks it carefully', async () => {
    const budget = await cf.create(A(), { entity: 'lead', label: 'Budget', type: 'money' });
    const keys = FORM_FIELDS.lead.keys.filter((k) => k !== 'website' && k !== 'gstin');
    const good = { sections: [sec('main', 'Basics', ['first_name', 'last_name', 'phones']), sec('more', 'More', [...keys.filter((k) => !['first_name', 'last_name', 'phones'].includes(k)), budget.code])], hidden: ['website', 'gstin'] };
    const saved = await layouts.saveStandard(A(), { entity: 'lead', layout: good });
    expect(saved.source).toBe('standard');
    expect(saved.layout!.sections.map((s) => s.title)).toEqual(['Basics', 'More']);
    expect(saved.layout!.hidden).toEqual(['website', 'gstin']);

    const bad = (layout: unknown, entity = 'lead') => layouts.saveStandard(A(), { entity, layout });
    await expect(bad({ sections: [sec('a', 'A', ['first_name']), sec('b', 'B', ['no_such'])], hidden: [] })).rejects.toThrow(/no longer exists/);
    await expect(bad({ sections: [sec('a', 'A', ['last_name'])], hidden: [] })).rejects.toThrow(/name field must be on the form/);
    await expect(bad({ sections: [sec('a', 'A', ['first_name'])], hidden: ['first_name'] })).rejects.toThrow(/cannot be hidden/);
    await expect(bad({ sections: [sec('a', '', ['first_name'])], hidden: [] })).rejects.toThrow(/needs a name/);
    await expect(bad({ sections: [sec('a', 'A', ['first_name']), sec('a', 'B', [])], hidden: [] })).rejects.toThrow(/share an id/);
    await expect(bad({ sections: Array.from({ length: 13 }, (_, i) => sec(`s${i}`, `S${i}`, i ? [] : ['first_name'])), hidden: [] })).rejects.toThrow(/at most 12 sections/);
    await expect(bad({ sections: [sec('a', 'A', ['name'])], hidden: [] }, 'bogus')).rejects.toThrow(/Choose leads/);
    await expect(layouts.saveStandard(A(), { entity: 'lead', pipeline_id: pipelineA, layout: good })).rejects.toThrow(/Only deals/);
    // A field placed twice stays where it was first put; a hidden field is not also placed.
    const twice = await layouts.saveStandard(A(), { entity: 'lead', layout: { sections: [sec('a', 'A', ['first_name', 'phones']), sec('b', 'B', ['phones', 'emails'])], hidden: ['emails'] } });
    expect(twice.layout!.sections.map((s) => s.fields)).toEqual([['first_name', 'phones'], []]);
    await cf.remove(A(), budget.id);
  });

  it('a person’s own layout wins over the company’s, is private, and can be switched off', async () => {
    await layouts.saveStandard(A(), { entity: 'contact', layout: { sections: [sec('a', 'Company way', ['first_name'])], hidden: [] } });
    await layouts.savePersonal(A(ajay), { entity: 'contact', layout: { sections: [sec('a', 'My way', ['last_name', 'first_name'])], hidden: ['salutation'] } });
    expect((await layouts.get(A(ajay), 'contact')).source).toBe('personal');
    expect((await layouts.get(A(ajay), 'contact')).layout!.sections[0].title).toBe('My way');
    // The editor can ask for the company's layout, or the person's own, by name.
    expect((await layouts.get(A(ajay), 'contact', undefined, 'standard')).layout!.sections[0].title).toBe('Company way');
    expect((await layouts.get(A(ann), 'contact', undefined, 'me'))).toMatchObject({ layout: null, source: 'default' });
    // Ann (the owner) still sees the company's: nobody sees another person's layout.
    expect((await layouts.get(A(ann), 'contact')).source).toBe('standard');
    expect((await admin.query(`SELECT count(*)::int n FROM form_layouts WHERE user_id = $1`, [ajay])).rows[0].n).toBe(1);

    // Switching personal layouts off hides them from the person, and stops new ones.
    const off = await layouts.setAllowPersonal(A(ann), 'contact', false);
    expect(off.allow_personal).toBe(false);
    expect((await layouts.get(A(ajay), 'contact')).source).toBe('standard');
    await expect(layouts.savePersonal(A(ajay), { entity: 'contact', layout: { sections: [sec('a', 'A', ['first_name'])], hidden: [] } })).rejects.toThrow(/switched off/);
    await layouts.setAllowPersonal(A(ann), 'contact', true);
    expect((await layouts.get(A(ajay), 'contact')).source).toBe('personal');
    await expect(layouts.setAllowPersonal(A(ann), 'contact', 'yes')).rejects.toThrow(/yes or no/);

    // Resetting goes back to the company's, or to the built-in one.
    expect((await layouts.reset(A(ajay), 'contact', undefined, 'me')).source).toBe('standard');
    const reset = await layouts.reset(A(ann), 'contact', undefined, 'standard');
    expect(reset).toMatchObject({ source: 'default', layout: null, allow_personal: true });
  });

  it('gives a deal pipeline its own layout, falling back to the company’s', async () => {
    const base = (title: string) => ({ sections: [sec('a', title, ['name', 'value'])], hidden: [] });
    await layouts.saveStandard(A(), { entity: 'deal', layout: base('Every pipeline') });
    await layouts.saveStandard(A(), { entity: 'deal', pipeline_id: pipelineB, layout: base('Exports only') });
    expect((await layouts.get(A(), 'deal', pipelineA)).layout!.sections[0].title).toBe('Every pipeline');
    expect(await layouts.get(A(), 'deal', pipelineB)).toMatchObject({ source: 'pipeline' });
    expect((await layouts.get(A(), 'deal', pipelineB)).layout!.sections[0].title).toBe('Exports only');
    await expect(layouts.get(A(), 'deal', 'not-a-pipeline')).rejects.toThrow(/pipeline does not exist/);
    // Own layout for one pipeline beats the pipeline's.
    await layouts.savePersonal(A(ajay), { entity: 'deal', pipeline_id: pipelineB, layout: base('Mine') });
    expect((await layouts.get(A(ajay), 'deal', pipelineB)).layout!.sections[0].title).toBe('Mine');
    expect((await layouts.get(A(ajay), 'deal', pipelineA)).layout!.sections[0].title).toBe('Every pipeline');
  });

  it('arranges quotes and invoices, each on its own, and never hides the customer or the date', async () => {
    const site = await cf.create(A(), { entity: 'quote', label: 'Site', type: 'text' });
    for (const entity of ['quote', 'invoice'] as const) {
      const start = await layouts.get(A(), entity);
      expect(start).toMatchObject({ layout: null, source: 'default' });
      expect(start.fields).toEqual({ keys: ['contact_id', 'place_of_supply', 'invoice_date', 'due_date', 'notes', 'terms_conditions'], locked: ['contact_id', 'invoice_date'] });
      const bad = (sections: unknown[], hidden: string[] = []) => layouts.saveStandard(A(), { entity, layout: { sections, hidden } });
      await expect(bad([sec('a', 'A', ['invoice_date'])], ['contact_id'])).rejects.toThrow(/customer field cannot be hidden: a quote or an invoice says who it is for/);
      await expect(bad([sec('a', 'A', ['contact_id'])], ['invoice_date'])).rejects.toThrow(/date field cannot be hidden: a quote or an invoice needs its date/);
      await expect(bad([sec('a', 'A', ['invoice_date'])])).rejects.toThrow(/customer field must be on the form/);
      await expect(bad([sec('a', 'A', ['contact_id'])])).rejects.toThrow(/date field must be on the form/);
      await expect(bad([sec('a', 'A', ['contact_id', 'invoice_date', 'first_name'])])).rejects.toThrow(/no longer exists/);
      await expect(bad([sec('a', 'A', ['contact_id', 'invoice_date', 'line_items'])])).rejects.toThrow(/no longer exists/);
    }
    // A quote's own field is a quote's, not an invoice's.
    const withSite = { sections: [sec('a', 'Who and when', ['invoice_date', 'contact_id']), sec('b', 'Words', [site.code, 'notes'])], hidden: ['terms_conditions', 'place_of_supply'] };
    await expect(layouts.saveStandard(A(), { entity: 'invoice', layout: withSite })).rejects.toThrow(/no longer exists/);
    expect((await layouts.saveStandard(A(), { entity: 'quote', layout: withSite })).layout).toMatchObject(withSite);
    expect((await layouts.get(A(ajay), 'quote'))).toMatchObject({ source: 'standard' });
    expect((await layouts.get(A(ajay), 'invoice')).source).toBe('default');
    await layouts.savePersonal(A(ajay), { entity: 'quote', layout: { sections: [sec('a', 'Mine', ['contact_id', 'invoice_date'])], hidden: [] } });
    expect((await layouts.get(A(ajay), 'quote')).layout!.sections[0].title).toBe('Mine');
    expect((await layouts.get(A(), 'quote')).layout!.sections[0].title).toBe('Who and when');
    expect((await layouts.get({ tenantId: tenantB, userId: bea }, 'quote')).source).toBe('default');
    await expect(layouts.saveStandard(A(), { entity: 'quote', pipeline_id: pipelineA, layout: withSite })).rejects.toThrow(/Only deals/);
    await cf.remove(A(), site.id);
  });

  it('keeps one company’s layouts and a person’s own from everyone else', async () => {
    expect((await layouts.get({ tenantId: tenantB, userId: bea }, 'lead')).source).toBe('default');
    await expect(
      db.query(`INSERT INTO form_layouts (tenant_id, entity, layout) VALUES ($1, 'lead', '{}')`, [tenantA], { tenantId: tenantB, userId: bea })
    ).rejects.toThrow(/row-level security/);
    // Another person in the same company cannot write a row in someone else's name.
    await expect(
      db.query(`INSERT INTO form_layouts (tenant_id, entity, user_id, layout) VALUES ($1, 'lead', $2, '{}')`, [tenantA, ann], { tenantId: tenantA, userId: ajay })
    ).rejects.toThrow(/row-level security/);
  });

  it('keeps the order and hiding of a record page’s boxes, per pipeline and per person, apart from the fields (ADM-13)', async () => {
    const boxes = (fields: string[], hidden: string[] = []) => ({ sections: [{ id: 'boxes', title: 'Boxes', fields }], hidden });
    await layouts.saveStandard(A(), { entity: 'boxes:deal', layout: boxes(['timeline', 'activities'], ['calls']) });
    const seen = await layouts.get({ tenantId: tenantA, userId: ajay }, 'boxes:deal', pipelineA);
    expect(seen).toMatchObject({ source: 'standard', layout: { hidden: ['calls'] } });
    expect(seen.fields.keys).toContain('recurring');
    await layouts.saveStandard(A(), { entity: 'boxes:deal', pipeline_id: pipelineA, layout: boxes(['activities', 'timeline']) });
    expect((await layouts.get(A(), 'boxes:deal', pipelineA)).source).toBe('pipeline');
    // The fields of the deal form are untouched by it.
    expect((await layouts.get(A(), 'boxes:deal')).layout?.sections[0].fields[0]).toBe('timeline');
    // Switching personal layouts off for deals switches them off for the deal's boxes too.
    await layouts.setAllowPersonal(A(), 'deal', false);
    await expect(layouts.savePersonal({ tenantId: tenantA, userId: ajay }, { entity: 'boxes:deal', layout: boxes(['timeline']) })).rejects.toThrow(/switched off/);
    await layouts.setAllowPersonal(A(), 'deal', true);
    await layouts.savePersonal({ tenantId: tenantA, userId: ajay }, { entity: 'boxes:deal', layout: boxes(['products']) });
    expect((await layouts.get({ tenantId: tenantA, userId: ajay }, 'boxes:deal')).source).toBe('personal');
    expect((await layouts.get(A(), 'boxes:deal')).source).toBe('standard');
    // Another company sees none of it, and only known boxes and kinds are taken.
    expect((await layouts.get({ tenantId: tenantB, userId: bea }, 'boxes:deal')).source).toBe('default');
    await expect(layouts.saveStandard(A(), { entity: 'boxes:lead', layout: boxes(['recurring']) })).rejects.toThrow(/no longer exists/);
    await expect(layouts.saveStandard(A(), { entity: 'boxes:nothing', layout: boxes([]) })).rejects.toThrow(/Choose/);
    await expect(layouts.saveStandard(A(), { entity: 'boxes:constructor', layout: boxes([]) })).rejects.toThrow(/Choose/);
  });

  it('keeps a record type’s boxes with the type: only its own company’s, and gone when the type is', async () => {
    const admin = new Pool({ connectionString: process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm', max: 1 });
    try {
      const type = (await admin.query(`INSERT INTO crm_record_types (tenant_id, name) VALUES ($1, 'Visits') RETURNING id`, [tenantA])).rows[0].id as string;
      const layout = { sections: [{ id: 'boxes', title: 'Boxes', fields: ['links'] }], hidden: ['timeline'] };
      await expect(layouts.saveStandard({ tenantId: tenantB, userId: bea }, { entity: `boxes:type:${type}`, layout })).rejects.toThrow();
      await layouts.saveStandard(A(), { entity: `boxes:type:${type}`, layout });
      await admin.query('DELETE FROM crm_record_types WHERE id = $1', [type]);
      expect((await admin.query('SELECT 1 FROM form_layouts WHERE entity = $1', [`boxes:type:${type}`])).rows).toHaveLength(0);
    } finally {
      await admin.end();
    }
  });
});
