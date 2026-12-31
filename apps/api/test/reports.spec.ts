import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Pool } from 'pg';
import { DatabaseService } from '../src/database/database.service.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { DealsService } from '../src/deals/deals.service.js';
import { LeadsService } from '../src/leads/leads.service.js';
import { LeadStagesService } from '../src/leads/lead-stages.service.js';
import { FunnelsService, type Funnel } from '../src/reports/funnels.service.js';
import { ReportsService } from '../src/reports/reports.service.js';
import { SchedulesService } from '../src/reports/schedules.service.js';
import { OutboxReportMailer } from '../src/reports/mailer.js';
import { requestWho } from '../src/common/request-context.js';

/**
 * Reports (CRM-43) on the real database. Funnel numbers are checked against histories written with exact timestamps, and
 * against histories written by the real services and read back from the timelines. Ann owns the company and sees everything;
 * Mia is a Sales manager (sets the sales plan); Raj is an Employee (his own records only).
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Reports', () => {
  let admin: Pool;
  let db: DatabaseService;
  let funnels: FunnelsService, reports: ReportsService, schedules: SchedulesService;
  let deals: DealsService, leads: LeadsService;
  let tenant: string, other: string, ann: string, mia: string, raj: string;
  let pipeline: string, s1: string, s2: string, s3: string, otherPipeline: string, o1: string;
  // A minute early, for a database clock that is a little behind this one.
  const started = new Date(Date.now() - 60_000);
  const stamp = Date.now();
  const who = (userId: string, t = tenant) => ({ tenantId: t, userId });
  const as = <T>(userId: string, fn: () => Promise<T>) => requestWho.run({ tenantId: tenant, userId }, fn);
  /** January 2027, 15:30 IST, as a timestamp. */
  const at = (md: string) => (md.length > 5 ? `${md}T15:30:00+05:30` : `2027-${md}T15:30:00+05:30`);
  const P = { from: '2027-01-01', to: '2027-01-31' };

  const lead = async (name: string, owner: string | null, created: string, status: string, moves: [string, string, string][] = []) => {
    const id = (await admin.query(`INSERT INTO leads (tenant_id, name, status, owner_id, created_at) VALUES ($1, $2, $3, $4, $5) RETURNING id`, [tenant, name, status, owner, at(created)])).rows[0].id as string;
    await admin.query(`INSERT INTO lead_activities (tenant_id, lead_id, activity_type, new_value, created_at) VALUES ($1, $2, 'created', 'Web', $3)`, [tenant, id, at(created)]);
    for (const [when, from, to] of moves) {
      await admin.query(`INSERT INTO lead_activities (tenant_id, lead_id, activity_type, old_value, new_value, created_at) VALUES ($1, $2, $3, $4, $5, $6)`, [tenant, id, to === 'converted' ? 'converted' : 'status_change', from, to, at(when)]);
    }
    return id;
  };
  /** A deal and its history. Stage moves are [when, from stage, to stage]; status moves are [when, from, to]. */
  const deal = async (
    name: string, owner: string, created: string, stage: string, status: string, value: number,
    stageMoves: [string, string, string][] = [], statusMoves: [string, string, string][] = [], pipelineId = pipeline
  ) => {
    const last = statusMoves.length ? statusMoves[statusMoves.length - 1][0] : null;
    const id = (
      await admin.query(
        `INSERT INTO deals (tenant_id, pipeline_id, stage_id, name, owner_id, value, status, status_updated_at, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [tenant, pipelineId, stage, name, owner, value, status, last ? at(last) : null, at(created)]
      )
    ).rows[0].id as string;
    await admin.query(`INSERT INTO deal_activities (tenant_id, deal_id, activity_type, new_value, created_at) VALUES ($1, $2, 'created', $3, $4)`, [tenant, id, name, at(created)]);
    for (const [when, from, to] of stageMoves) {
      await admin.query(`INSERT INTO deal_activities (tenant_id, deal_id, activity_type, old_value, new_value, created_at) VALUES ($1, $2, 'stage_change', $3, $4, $5)`, [tenant, id, from, to, at(when)]);
    }
    for (const [when, from, to] of statusMoves) {
      await admin.query(`INSERT INTO deal_activities (tenant_id, deal_id, activity_type, old_value, new_value, created_at) VALUES ($1, $2, 'status_change', $3, $4, $5)`, [tenant, id, from, to, at(when)]);
    }
    return id;
  };
  const counts = (f: Funnel) => ({ stages: f.stages.map((s) => s.count), won: f.won.count, lost: f.lost.count });

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await admin.query(`INSERT INTO tenants (name) VALUES ('Reports A'), ('Reports B') RETURNING id`)).rows.map((r) => r.id);
    [ann, mia, raj] = (await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x') RETURNING id`, ['ann', 'mia', 'raj'].map((n) => `${n}.rep${stamp}@example.com`))).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $4, 'owner'), ($2, $4, 'member'), ($3, $4, 'member')`, [ann, mia, raj, tenant]);
    const manager = (await admin.query(`SELECT id FROM crm_roles WHERE tenant_id = $1 AND name = 'Sales manager'`, [tenant])).rows[0].id;
    await admin.query(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) VALUES ($1, $2, $3)`, [tenant, manager, mia]);
    db = new DatabaseService();
    await db.onModuleInit();
    const cf = new CustomFieldsService(db);
    deals = new DealsService(db, { notify: vi.fn() } as any, cf);
    leads = new LeadsService(db, { assignLead: vi.fn().mockResolvedValue({}), assignUnowned: vi.fn() } as any, { notify: vi.fn() } as any, new LeadStagesService(db), cf);
    funnels = new FunnelsService(db);
    reports = new ReportsService(db);
    schedules = new SchedulesService(db, funnels, reports, new OutboxReportMailer(db));
    [pipeline, otherPipeline] = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true), ($1, 'Renewals', false) RETURNING id`, [tenant])).rows.map((r) => r.id);
    [s1, s2, s3] = (await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]'), ($1, 'Talking', 2, 30, '[]'), ($1, 'Proposal', 3, 60, '[]') RETURNING id`, [pipeline])).rows.map((r) => r.id);
    o1 = (await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'Start', 1, 10, '[]') RETURNING id`, [otherPipeline])).rows[0].id;
  });

  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2, $3)', [ann, mia, raj]);
    await admin.end();
    await db.onModuleDestroy();
  });

  describe('deal funnels from a known history', () => {
    beforeAll(async () => {
      // D1: New, Talking, Proposal, won.
      await deal('D1', ann, '01-02', s3, 'won', 100000, [['01-05', s1, s2], ['01-10', s2, s3]], [['01-12', 'open', 'won']]);
      // D2: New, Talking, lost.
      await deal('D2', ann, '01-03', s2, 'lost', 200000, [['01-06', s1, s2]], [['01-08', 'open', 'lost']]);
      // D3: won straight from New, then moved to lost: counts, as won.
      await deal('D3', ann, '01-04', s1, 'lost', 300000, [], [['01-09', 'open', 'won'], ['01-20', 'won', 'lost']]);
      // D4: lost, then won again: does not count in the conversion funnel.
      await deal('D4', ann, '01-05', s1, 'won', 400000, [], [['01-07', 'open', 'lost'], ['01-15', 'lost', 'won']]);
      // D5: still open, moved to Talking late in the month.
      await deal('D5', ann, '01-06', s2, 'open', 500000, [['01-25', s1, s2]]);
      // D6 (Raj): in Talking since before the month began, still open.
      await deal('D6', raj, '2026-12-20', s2, 'open', 600000, [['2026-12-28', s1, s2]]);
      // D7: closed before the month began.
      await deal('D7', ann, '2026-12-01', s2, 'lost', 700000, [['2026-12-10', s1, s2]], [['2026-12-15', 'open', 'lost']]);
      // D8 (Raj): New, Talking, won.
      await deal('D8', raj, '01-08', s2, 'won', 800000, [['01-09', s1, s2]], [['01-18', 'open', 'won']]);
      // A deal in another pipeline stays out of this pipeline's funnel.
      await deal('Other', ann, '01-08', o1, 'won', 900000, [], [['01-18', 'open', 'won']], otherPipeline);
    });

    it('classic: the stages records were in at some time in the period, counted once each', async () => {
      const f = await funnels.funnel(who(ann), { kind: 'deals', mode: 'classic', ...P, pipeline_id: pipeline });
      expect(f.pipeline?.id).toBe(pipeline);
      expect(f.stages.map((s) => s.name)).toEqual(['New', 'Talking', 'Proposal']);
      // New: D1 D2 D3 D4 D5 D8. Talking: D1 D2 D5 D6 D8 (D6 sat there through the month). Proposal: D1.
      expect(counts(f)).toEqual({ stages: [6, 5, 1], won: 4, lost: 3 });
      // Won in the month: D1 D3 D4 D8. Lost in the month: D2 D3 D4 (D7 was lost in December).
      expect(f.won.value_in_paise).toBe(100000 + 300000 + 400000 + 800000);
      expect(f.lost.value_in_paise).toBe(200000 + 300000 + 400000);
      expect(f.stages[0].value_in_paise).toBe(100000 + 200000 + 300000 + 400000 + 500000 + 800000);
    });

    it('conversion: a won record counts in every stage, a lost one only in those it was in', async () => {
      const f = await funnels.funnel(who(ann), { kind: 'deals', mode: 'conversion', ...P, pipeline_id: pipeline });
      // Won, so in every stage whatever they skipped: D1, D3 (from New; a later loss does not remove it), D8 (from Talking). D2 was lost after New and Talking.
      // D4 was lost and then won, so it does not count. D5, D6 are still open; D7 closed before the month.
      expect(counts(f)).toEqual({ stages: [4, 4, 3], won: 3, lost: 1 });
      expect(f.won.value_in_paise).toBe(100000 + 300000 + 800000);
      expect(f.lost.value_in_paise).toBe(200000);
    });

    it('a record moved from won to lost counts, and one moved from lost to won does not', async () => {
      const f = await funnels.funnel(who(ann), { kind: 'deals', mode: 'conversion', from: '2027-01-09', to: '2027-01-09', pipeline_id: pipeline });
      expect(counts(f)).toEqual({ stages: [1, 1, 1], won: 1, lost: 0 }); // D3 won on the 9th
      const later = await funnels.funnel(who(ann), { kind: 'deals', mode: 'conversion', from: '2027-01-15', to: '2027-01-31', pipeline_id: pipeline });
      // On the 15th D4 went from lost to won: not counted. The 20th, D3 went won to lost: not counted again (its win was on the 9th).
      expect(counts(later)).toEqual({ stages: [1, 1, 1], won: 1, lost: 0 }); // only D8 (won on the 18th)
    });

    it('the period is read in IST and filters by owner and pipeline', async () => {
      // 01-12 at 15:30 IST is inside the 12th; the 11th and the 13th do not include it.
      expect((await funnels.funnel(who(ann), { kind: 'deals', mode: 'conversion', from: '2027-01-11', to: '2027-01-11', pipeline_id: pipeline })).won.count).toBe(0);
      expect((await funnels.funnel(who(ann), { kind: 'deals', mode: 'conversion', from: '2027-01-12', to: '2027-01-12', pipeline_id: pipeline })).won.count).toBe(1);
      // A deal won at 00:10 IST on the 13th (18:40 UTC on the 12th) belongs to the 13th.
      const late = await deal('Late', ann, '01-02', s1, 'won', 1000, [], []);
      await admin.query(`INSERT INTO deal_activities (tenant_id, deal_id, activity_type, old_value, new_value, created_at) VALUES ($1, $2, 'status_change', 'open', 'won', '2027-01-12T18:40:00Z')`, [tenant, late]);
      expect((await funnels.funnel(who(ann), { kind: 'deals', mode: 'conversion', from: '2027-01-12', to: '2027-01-12', pipeline_id: pipeline })).won.count).toBe(1);
      expect((await funnels.funnel(who(ann), { kind: 'deals', mode: 'conversion', from: '2027-01-13', to: '2027-01-13', pipeline_id: pipeline })).won.count).toBe(1);
      await admin.query(`DELETE FROM deals WHERE id = $1`, [late]);
      const raj_ = await funnels.funnel(who(ann), { kind: 'deals', mode: 'classic', ...P, pipeline_id: pipeline, owner_id: raj });
      expect(counts(raj_)).toEqual({ stages: [1, 2, 0], won: 1, lost: 0 });
      const other_ = await funnels.funnel(who(ann), { kind: 'deals', mode: 'conversion', ...P, pipeline_id: otherPipeline });
      expect(counts(other_)).toEqual({ stages: [1], won: 1, lost: 0 });
      expect((await funnels.funnel(who(ann), { kind: 'deals', mode: 'classic', ...P })).pipeline?.id).toBe(pipeline); // the default pipeline
    });

    it('an Employee sees the funnel of their own records only', async () => {
      const mine = await as(raj, () => funnels.funnel(who(raj), { kind: 'deals', mode: 'classic', ...P, pipeline_id: pipeline }));
      expect(counts(mine)).toEqual({ stages: [1, 2, 0], won: 1, lost: 0 });
      const conv = await as(raj, () => funnels.funnel(who(raj), { kind: 'deals', mode: 'conversion', ...P, pipeline_id: pipeline }));
      expect(counts(conv)).toEqual({ stages: [1, 1, 1], won: 1, lost: 0 });
    });

    it('never counts another company', async () => {
      await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $2, 'owner')`, [ann, other]);
      const f = await funnels.funnel(who(ann, other), { kind: 'deals', mode: 'classic', ...P });
      expect(f.stages).toEqual([]);
      const l = await funnels.funnel(who(ann, other), { kind: 'leads', mode: 'classic', ...P });
      expect(l.stages.every((s) => s.count === 0)).toBe(true);
    });
  });

  describe('lead funnels from a known history', () => {
    beforeAll(async () => {
      // New, Contacted, Qualified, converted.
      await lead('L1', ann, '01-02', 'converted', [['01-04', 'new', 'contacted'], ['01-06', 'contacted', 'qualified'], ['01-08', 'qualified', 'converted']]);
      // New, Contacted, lost (Not a fit). Raj's.
      await lead('L2', raj, '01-03', 'unqualified', [['01-05', 'new', 'contacted'], ['01-07', 'contacted', 'unqualified']]);
      // Lost, then converted: does not count in the conversion funnel.
      await lead('L3', ann, '01-03', 'converted', [['01-05', 'new', 'unqualified'], ['01-10', 'unqualified', 'converted']]);
      // Skipped Contacted; still being worked.
      await lead('L4', ann, '01-04', 'qualified', [['01-06', 'new', 'qualified']]);
      // Converted, then moved to lost: counts, as converted.
      await lead('L5', ann, '01-05', 'unqualified', [['01-09', 'new', 'converted'], ['01-15', 'converted', 'unqualified']]);
    });

    it('classic and conversion numbers', async () => {
      const classic = await funnels.funnel(who(ann), { kind: 'leads', mode: 'classic', ...P });
      expect(classic.stages.map((s) => s.name)).toEqual(['New', 'Contacted', 'Qualified']);
      // New: all five. Contacted: L1 L2. Qualified: L1 L4. Converted: L1 L3 L5. Lost: L2 L3 L5.
      expect(counts(classic)).toEqual({ stages: [5, 2, 2], won: 3, lost: 3 });
      const conv = await funnels.funnel(who(ann), { kind: 'leads', mode: 'conversion', ...P });
      // L1 and L5 converted, so in every stage; L2 lost after New and Contacted; L3 does not count; L4 is open.
      expect(counts(conv)).toEqual({ stages: [3, 3, 2], won: 2, lost: 1 });
    });

    it('is limited by owner and by role scope', async () => {
      expect(counts(await funnels.funnel(who(ann), { kind: 'leads', mode: 'conversion', ...P, owner_id: raj }))).toEqual({ stages: [1, 1, 0], won: 0, lost: 1 });
      const mine = await as(raj, () => funnels.funnel(who(raj), { kind: 'leads', mode: 'conversion', ...P }));
      expect(counts(mine)).toEqual({ stages: [1, 1, 0], won: 0, lost: 1 });
    });

    it('ignores a lead that is in the recycle bin', async () => {
      const id = await lead('Binned', ann, '01-02', 'converted', [['01-03', 'new', 'converted']]);
      expect((await funnels.funnel(who(ann), { kind: 'leads', mode: 'conversion', ...P })).won.count).toBe(3);
      await admin.query(`DELETE FROM leads WHERE id = $1`, [id]);
    });
  });

  describe('leads that were added already won or lost, or merged', () => {
    let eve: string;
    const M = { from: '2027-03-01', to: '2027-03-31' };
    const on = (md: string) => `2027-${md}`;
    const get = (mode: string, q: Record<string, string> = {}) => funnels.funnel(who(ann), { kind: 'leads', mode, ...M, owner_id: eve, ...q });
    /** Never above 100 %, never NaN: no row can hold more records than the funnel has. */
    const sound = (f: Funnel) => {
      for (const n of [...f.stages.map((s) => s.count), f.won.count, f.lost.count, f.direct]) expect(n).toBeLessThanOrEqual(f.total);
    };
    const closedAt = (id: string, status: string | null, converted: string | null = null) =>
      admin.query(`UPDATE leads SET status_updated_at = $2, converted_at = $3 WHERE id = $1`, [id, status, converted]);

    beforeAll(async () => {
      eve = (await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x') RETURNING id`, [`eve.rep${stamp}@example.com`])).rows[0].id;
      await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $2, 'member')`, [eve, tenant]);
    });
    // A lead still in a stage counts in every later period, so each test starts with none of the others' leads.
    afterEach(async () => {
      await admin.query(`DELETE FROM leads WHERE owner_id = $1`, [eve]);
    });
    afterAll(async () => {
      await admin.query(`DELETE FROM leads WHERE owner_id = $1`, [eve]);
      await admin.query('DELETE FROM users WHERE id = $1', [eve]);
    });

    it('shows nothing, and no share, when there are no leads', async () => {
      for (const mode of ['classic', 'conversion']) expect(await get(mode)).toMatchObject({ total: 0, direct: 0, won: { count: 0 }, lost: { count: 0 } });
    });

    it('counts them where they closed, in no open stage, and agrees with the leads list and the report per person', async () => {
      await lead('Direct won', eve, on('03-02'), 'converted');
      await lead('Direct lost', eve, on('03-03'), 'unqualified');
      await lead('Usual', eve, on('03-04'), 'converted', [[on('03-05'), 'new', 'contacted'], [on('03-06'), 'contacted', 'converted']]);
      for (const mode of ['classic', 'conversion']) {
        const f = await get(mode);
        // The one that went through stages was won: the conversion funnel counts it in all of them.
        expect(counts(f)).toEqual({ stages: [1, 1, mode === 'conversion' ? 1 : 0], won: 2, lost: 1 });
        expect(f).toMatchObject({ total: 3, direct: 2 });
        sound(f);
        const listed = async (status: string) => (await leads.list({ tenantId: tenant, userId: ann }, { status, owner: eve, ...M } as any)).total;
        expect([await listed('converted'), await listed('unqualified')]).toEqual([f.won.count, f.lost.count]);
      }
      expect((await reports.people(who(ann), { ...M, owner_id: eve })).rows[0]).toMatchObject({ leads_new: 3, leads_converted: 2, leads_lost: 1 });
    });

    it('a lead added won and later lost counts as won, and one added lost and later won does not count', async () => {
      await lead('Won then lost', eve, on('03-10'), 'unqualified', [[on('03-12'), 'converted', 'unqualified']]);
      let f = await get('conversion', { from: on('03-10'), to: on('03-13') });
      expect(counts(f)).toEqual({ stages: [0, 0, 0], won: 1, lost: 0 });
      expect(f).toMatchObject({ total: 1, direct: 1 });
      await lead('Lost then won', eve, on('03-10'), 'converted', [[on('03-12'), 'unqualified', 'converted']]);
      f = await get('conversion', { from: on('03-10'), to: on('03-13') });
      expect(counts(f)).toEqual({ stages: [0, 0, 0], won: 1, lost: 0 });
      // The classic funnel says what happened in the period: both were won and both were lost.
      const c = await get('classic', { from: on('03-10'), to: on('03-13') });
      expect([c.won.count, c.lost.count, c.total]).toEqual([2, 2, 2]);
      sound(c);
    });

    it('uses the day it was closed, by the day in India', async () => {
      const id = await lead('Old data', eve, '2026-11-01', 'converted');
      await closedAt(id, '2027-03-25T12:00:00Z', '2027-03-20T18:40:00Z'); // 00:10 on the 21st in India
      const won = async (day: string) => (await get('conversion', { from: on(day), to: on(day) })).won.count;
      expect([await won('03-20'), await won('03-21'), await won('03-25')]).toEqual([0, 1, 0]);
      await closedAt(id, '2027-03-20T18:20:00Z'); // no conversion time: the last change of status, 23:50 on the 20th
      expect([await won('03-20'), await won('03-21')]).toEqual([1, 0]);
      await closedAt(id, null);
      expect((await get('conversion', { from: '2026-11-01', to: '2026-11-01' })).won.count).toBe(1);
      // Still open: not counted as closed.
      await admin.query(`UPDATE leads SET status = 'contacted' WHERE id = $1`, [id]);
      expect((await get('conversion', { from: '2026-11-01', to: '2026-11-01' })).total).toBe(0);
    });

    it('a merge does not make the kept lead’s funnel tell the other lead’s story', async () => {
      const keep = await lead('Keep', eve, '2027-04-02', 'contacted', [['2027-04-03', 'new', 'contacted']]);
      const gone = await lead('Gone', eve, '2027-04-01', 'unqualified', [['2027-04-02', 'new', 'qualified'], ['2027-04-05', 'qualified', 'unqualified']]);
      const A = { from: '2027-04-01', to: '2027-04-30' };
      expect((await get('classic', A)).lost.count).toBe(1);
      await as(ann, () => leads.merge({ tenantId: tenant, userId: ann }, { keep_id: keep, merge_ids: [gone] }));
      const f = await get('classic', A);
      expect(counts(f)).toEqual({ stages: [1, 1, 0], won: 0, lost: 0 });
      expect((await get('conversion', A)).total).toBe(0);
      expect((await reports.people(who(ann), { ...A, owner_id: eve })).rows[0]).toMatchObject({ leads_new: 1, leads_lost: 0 });
      const { rows } = await admin.query(`SELECT DISTINCT merged_from FROM lead_activities WHERE lead_id = $1 AND merged_from IS NOT NULL`, [keep]);
      expect(rows).toEqual([{ merged_from: gone }]);
    });

    it('a stage reached with no line in the history still counts', async () => {
      // Contacted, then Qualified without a line (a merge raised it), then lost.
      await lead('Raised', eve, '2027-05-02', 'unqualified', [['2027-05-03', 'new', 'contacted'], ['2027-05-06', 'qualified', 'unqualified']]);
      const A = { from: '2027-05-01', to: '2027-05-31' };
      for (const mode of ['classic', 'conversion']) expect(counts(await get(mode, A))).toEqual({ stages: [1, 1, 1], won: 0, lost: 1 });
      // The last change has no line: it is counted when the status last changed.
      const id = await lead('Quiet', eve, '2027-06-02', 'converted', [['2027-06-03', 'new', 'contacted']]);
      await closedAt(id, '2027-06-10T06:00:00Z');
      expect(counts(await get('conversion', { from: '2027-06-10', to: '2027-06-10' }))).toEqual({ stages: [1, 1, 1], won: 1, lost: 0 });
    });
  });

  describe('funnels built by the real services match the timelines', () => {
    /** Reads one record's timeline (oldest first) and works out, independently of the SQL, which stages it was ever in and how it ended. */
    const replay = (acts: { activity_type: string; old_value: string | null; new_value: string | null; created_at: Date }[], first: string, order: string[], isWon: (c: string) => boolean, isLost: (c: string) => boolean, kind: 'lead' | 'deal') => {
      const moves = acts
        .filter((a) => (kind === 'deal' ? ['stage_change', 'status_change'] : ['status_change', 'converted']).includes(a.activity_type))
        .sort((a, b) => a.created_at.getTime() - b.created_at.getTime());
      const stages = new Set<string>([first]);
      let cur = first;
      let outcome: 'won' | 'lost' | null = null;
      let everWon = false;
      let passed = new Set<string>();
      for (const m of moves) {
        const to = m.new_value!;
        const sem: 'won' | 'lost' | null = kind === 'deal' ? (m.activity_type === 'status_change' && (to === 'won' || to === 'lost') ? to : null) : isWon(to) ? 'won' : isLost(to) ? 'lost' : null;
        if (sem) {
          if (sem === 'won') everWon = true;
          if (outcome === null || (outcome === 'lost' && sem === 'lost')) {
            if (outcome === null) outcome = sem;
            passed = new Set(stages);
          }
        } else if (kind === 'deal' ? m.activity_type === 'stage_change' : true) {
          cur = to;
          stages.add(cur);
        }
      }
      const counted = outcome === 'won' || (outcome === 'lost' && !everWon);
      return { stages, outcome: counted ? outcome : null, conv: outcome === 'won' ? order : order.filter((s) => passed.has(s)) };
    };

    it('deals moved through the service', async () => {
      const ctx = { tenantId: tenant, userId: ann };
      const make = async (stages: string[]) => {
        const d = await as(ann, () => deals.createDeal(ctx, { name: `Svc ${Math.random()}`, pipeline_id: pipeline, stage_id: stages[0], value: 100000 }));
        for (const s of stages.slice(1)) await as(ann, () => deals.updateDeal(ctx, d.id, { stage_id: s }));
        return d.id as string;
      };
      const a = await make([s1, s2, s3]);
      await as(ann, () => deals.updateDeal(ctx, a, { status: 'won' }));
      const b = await make([s1, s2]);
      await as(ann, () => deals.updateDeal(ctx, b, { status: 'lost', lost_reason: 'Price' }));
      const c = await make([s1]);
      await as(ann, () => deals.updateDeal(ctx, c, { status: 'won' }));
      await as(ann, () => deals.updateDeal(ctx, c, { status: 'lost', lost_reason: 'Cancelled' }));
      const d = await make([s1]);
      await as(ann, () => deals.updateDeal(ctx, d, { status: 'lost', lost_reason: 'Price' }));
      await as(ann, () => deals.updateDeal(ctx, d, { status: 'won' }));
      const e = await make([s1, s2]);
      // A bulk move reopens a closed deal and logs both changes.
      await as(ann, () => deals.bulk(ctx, { ids: [b], action: 'stage', stage_id: s3 }));

      const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
      const yesterday = new Date(Date.now() + 330 * 60000 - 86400000).toISOString().slice(0, 10);
      const ids = [a, b, c, d, e];
      const order = [s1, s2, s3];
      const expected = { classic: [0, 0, 0], conv: [0, 0, 0], won: 0, lost: 0, cwon: 0, clost: 0 };
      for (const id of ids) {
        const tl = await deals.getTimeline(tenant, id);
        const acts = tl.activities.map((x: any) => ({ ...x, created_at: new Date(x.created_at) }));
        const firstMove = [...acts].reverse().find((x: any) => x.activity_type === 'stage_change');
        const start = firstMove ? firstMove.old_value : tl.deal.stage_id;
        const r = replay(acts, start, order, () => false, () => false, 'deal');
        // Classic: every stage it was ever in. (All the moves happen today, so the whole history is inside the period.)
        for (const s of r.stages) expected.classic[order.indexOf(s)]++;
        const statuses = acts.filter((x: any) => x.activity_type === 'status_change' && ['won', 'lost'].includes(x.new_value));
        if (statuses.some((x: any) => x.new_value === 'won')) expected.won++;
        if (statuses.some((x: any) => x.new_value === 'lost')) expected.lost++;
        if (r.outcome) {
          for (const s of r.conv) expected.conv[order.indexOf(s)]++;
          if (r.outcome === 'won') expected.cwon++;
          else expected.clost++;
        }
      }
      const classic = await funnels.funnel(who(ann), { kind: 'deals', mode: 'classic', from: yesterday, to: today, pipeline_id: pipeline, owner_id: ann });
      const conv = await funnels.funnel(who(ann), { kind: 'deals', mode: 'conversion', from: yesterday, to: today, pipeline_id: pipeline, owner_id: ann });
      // The test deals and the known history above share Ann; the known history is in January 2027 and not in this window.
      expect(classic.stages.map((s) => s.count)).toEqual(expected.classic);
      expect(classic.won.count).toBe(expected.won);
      expect(classic.lost.count).toBe(expected.lost);
      expect(conv.stages.map((s) => s.count)).toEqual(expected.conv);
      expect([conv.won.count, conv.lost.count]).toEqual([expected.cwon, expected.clost]);
      // And the numbers are what the story says: A won at Proposal, B lost at Talking and then reopened, C won then lost, D lost then won.
      expect(expected.classic).toEqual([5, 3, 2]);
      expect(expected.cwon).toBe(2);
    });

    it('leads moved through the service', async () => {
      const ctx = { tenantId: tenant, userId: ann };
      const mk = async (name: string, path: string[]) => {
        const l = await as(ann, () => leads.createLead(tenant, { name, phone: `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}` }, ann));
        for (const s of path) await as(ann, () => leads.updateLead(tenant, l.id, { status: s, ...(s === 'unqualified' ? { lost_reason: 'No budget' } : {}) }, ann));
        return l.id as string;
      };
      void ctx;
      const ids = [await mk('S1', ['contacted', 'qualified', 'unqualified']), await mk('S2', ['unqualified']), await mk('S3', ['contacted']), await mk('S4', ['qualified', 'unqualified', 'contacted'])];
      const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
      const yesterday = new Date(Date.now() + 330 * 60000 - 86400000).toISOString().slice(0, 10);
      const order = ['new', 'contacted', 'qualified'];
      const exp = { classic: [0, 0, 0], conv: [0, 0, 0], lost: 0, clost: 0 };
      for (const id of ids) {
        const acts = (await leads.getTimeline(tenant, id)).activities.map((x: any) => ({ ...x, created_at: new Date(x.created_at) }));
        const r = replay(acts, 'new', order, (c) => c === 'converted', (c) => c === 'unqualified', 'lead');
        for (const s of r.stages) if (order.includes(s)) exp.classic[order.indexOf(s)]++;
        if (acts.some((x: any) => x.activity_type === 'status_change' && x.new_value === 'unqualified')) exp.lost++;
        if (r.outcome === 'lost') {
          for (const s of r.conv) exp.conv[order.indexOf(s)]++;
          exp.clost++;
        }
      }
      const classic = await funnels.funnel(who(ann), { kind: 'leads', mode: 'classic', from: yesterday, to: today, owner_id: ann });
      const conv = await funnels.funnel(who(ann), { kind: 'leads', mode: 'conversion', from: yesterday, to: today, owner_id: ann });
      expect(classic.stages.map((s) => s.count)).toEqual(exp.classic);
      expect(classic.lost.count).toBe(exp.lost);
      expect(conv.stages.map((s) => s.count)).toEqual(exp.conv);
      expect(conv.lost.count).toBe(exp.clost);
      // S1 lost after Qualified; S2 lost from New; S3 open; S4 lost after Qualified and then moved back to Contacted: counts at its loss.
      expect(exp.classic).toEqual([4, 3, 2]);
      expect(exp.conv).toEqual([3, 1, 2]);
    });
  });

  describe('reports per person', () => {
    it('counts leads, deals and activities per owner for the period, under the asker\'s scope', async () => {
      // The tests above make some records by the real clock, which falls inside the fixed month when they run in January 2027.
      for (const table of ['leads', 'deals']) await admin.query(`UPDATE ${table} SET owner_id = NULL WHERE tenant_id = $1 AND created_at BETWEEN $2 AND now()`, [tenant, started]);
      await admin.query(
        `INSERT INTO crm_activities (tenant_id, lead_id, kind, subject, deadline, responsible_id, created_by, created_at, completed_at)
         SELECT $1, l.id, 'todo', 'Call', $3::timestamptz, $2, $2, $4::timestamptz, $5::timestamptz FROM leads l WHERE l.name = 'L1' AND l.tenant_id = $1`,
        [tenant, raj, at('01-20'), at('01-10'), at('01-11')]
      );
      await admin.query(
        `INSERT INTO crm_activities (tenant_id, lead_id, kind, subject, deadline, responsible_id, created_by, created_at)
         SELECT $1, l.id, 'todo', 'Chase', '2020-01-01', $2, $2, $3::timestamptz FROM leads l WHERE l.name = 'L1' AND l.tenant_id = $1`,
        [tenant, ann, at('01-12')]
      );
      const r = await reports.people(who(ann), P);
      const by = (id: string) => r.rows.find((x) => x.owner_id === id)!;
      // Ann: leads L1 L3 L4 L5 created (4); converted L1 L3 L5 (3); lost L3 L5 (L2 is Raj's).
      expect(by(ann)).toMatchObject({ leads_new: 4, leads_converted: 3, leads_lost: 2, deals_new: 6, deals_won: 3, deals_won_value_in_paise: 100000 + 400000 + 900000, deals_lost: 2 });
      // Ann's won in the month by current status: D1, D4 and the other-pipeline deal. D3 and D2 are lost.
      expect(by(ann).activities_created).toBe(1);
      expect(by(ann).activities_overdue).toBe(1);
      expect(by(raj)).toMatchObject({ leads_new: 1, leads_converted: 0, leads_lost: 1, deals_new: 1, deals_won: 1, deals_won_value_in_paise: 800000, deals_lost: 0, activities_created: 1, activities_completed: 1, activities_overdue: 0 });
      // An Employee sees only their own numbers.
      const mine = await as(raj, () => reports.people(who(raj), P));
      expect(mine.rows.map((x) => x.owner_id)).toEqual([raj]);
      expect(mine.rows[0].deals_won).toBe(1);
      // The owner filter.
      expect((await reports.people(who(ann), { ...P, owner_id: raj })).rows.map((x) => x.owner_id)).toEqual([raj]);
    });

    it('rejects a bad date', async () => {
      await expect(reports.people(who(ann), { from: '2027-13-01' })).rejects.toThrow(/must look like/);
      await expect(reports.people(who(ann), { from: '2027-02-01', to: '2027-01-01' })).rejects.toThrow(/after/);
    });
  });

  describe('sales plan', () => {
    it('sets targets with the right, and shows plan against actual by IST month', async () => {
      // Raj wins one deal late on 31 January IST and one just after midnight, which is February.
      await deal('Jan close', raj, '01-02', s1, 'won', 500000, [], []);
      await deal('Feb close', raj, '01-02', s1, 'won', 700000, [], []);
      await admin.query(`UPDATE deals SET status_updated_at = '2027-01-31T18:00:00Z' WHERE name = 'Jan close' AND tenant_id = $1`, [tenant]);
      await admin.query(`UPDATE deals SET status_updated_at = '2027-01-31T19:00:00Z' WHERE name = 'Feb close' AND tenant_id = $1`, [tenant]);

      await expect(as(raj, () => reports.saveTargets(who(raj), { month: '2027-01', targets: [{ user_id: raj, amount_in_paise: 100 }] }))).rejects.toThrow(/permission/);
      const saved = await as(mia, () => reports.saveTargets(who(mia), { month: '2027-01', targets: [{ user_id: raj, amount_in_paise: 2000000, deals: 3 }, { user_id: ann, amount_in_paise: 1000000 }] }));
      const row = saved.rows.find((r) => r.user_id === raj)!;
      // Raj's January: D8 (8,00,000 on 18 Jan) and Jan close (5,00,000) = 13,00,000 in 2 deals; Feb close is next month.
      expect(row).toMatchObject({ month: '2027-01', target_in_paise: 2000000, target_deals: 3, actual_in_paise: 800000 + 500000, actual_deals: 2 });
      const feb = await as(mia, () => reports.salesPlan(who(mia), { month: '2027-02' }));
      expect(feb.rows.find((r) => r.user_id === raj)).toMatchObject({ target_in_paise: 0, actual_in_paise: 700000, actual_deals: 1 });
      // An update changes the line, and an empty line removes it.
      await as(mia, () => reports.saveTargets(who(mia), { month: '2027-01', targets: [{ user_id: raj, amount_in_paise: 3000000, deals: null }, { user_id: ann, amount_in_paise: 0, deals: null }] }));
      const again = await as(mia, () => reports.salesPlan(who(mia), { month: '2027-01' }));
      expect(again.rows.find((r) => r.user_id === raj)).toMatchObject({ target_in_paise: 3000000, target_deals: null });
      expect(again.rows.find((r) => r.user_id === ann)?.target_in_paise).toBe(0);
      expect((await admin.query(`SELECT count(*)::int AS n FROM sales_targets WHERE tenant_id = $1`, [tenant])).rows[0].n).toBe(1);
      // Without the right a person sees only their own line, and others' targets stay private.
      const mineOnly = await as(raj, () => reports.salesPlan(who(raj), { month: '2027-01' }));
      expect(mineOnly.can_set).toBe(false);
      expect(mineOnly.rows.map((r) => r.user_id)).toEqual([raj]);
      // Months across the year and bad input.
      expect((await reports.salesPlan(who(mia), { from: '2027-01', to: '2027-03' })).rows.filter((r) => r.user_id === raj).map((r) => r.month)).toEqual(['2027-01', '2027-02', '2027-03']);
      await expect(reports.saveTargets(who(mia), { month: 'soon', targets: [] })).rejects.toThrow(/month/);
      await expect(reports.saveTargets(who(mia), { month: '2027-01', targets: [{ user_id: ann, amount_in_paise: -5 }] })).rejects.toThrow(/rupee amount/);
      const stranger = (await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x') RETURNING id`, [`stranger.rep${stamp}@example.com`])).rows[0].id;
      await expect(reports.saveTargets(who(mia), { month: '2027-01', targets: [{ user_id: stranger, amount_in_paise: 100 }] })).rejects.toThrow(/active members/);
      await admin.query(`DELETE FROM users WHERE id = $1`, [stranger]);
    });
  });

  describe('scheduled emails', () => {
    const monday9 = (date: string) => new Date(`${date}T09:05:00+05:30`); // 4 Jan 2027 is a Monday
    const outbox = async (sid?: string) =>
      (await admin.query(`SELECT to_email, subject, html, status FROM report_outbox WHERE tenant_id = $1 ${sid ? 'AND schedule_id = $2' : ''} ORDER BY created_at`, sid ? [tenant, sid] : [tenant])).rows;

    it('sends each due schedule once per slot to the active recipients', async () => {
      const s = await as(ann, () => schedules.create(who(ann), { name: 'Monday numbers', report: 'people', period: 'last_7_days', weekday: 1, send_time: '09:00', recipient_ids: [ann, mia, raj] }));
      expect(s).toMatchObject({ weekday: 1, send_time: '09:00' });
      // Before the time, on another day: nothing.
      expect(await schedules.sweep(new Date('2027-01-04T08:50:00+05:30'))).toBe(0);
      expect(await schedules.sweep(monday9('2027-01-05'))).toBe(0);
      // At 09:05 on Monday it is sent, to all three, once.
      expect(await schedules.sweep(monday9('2027-01-04'))).toBe(1);
      expect(await schedules.sweep(monday9('2027-01-04'))).toBe(0);
      expect(await schedules.sweep(new Date('2027-01-04T11:00:00+05:30'))).toBe(0);
      let mails = await outbox(s.id);
      expect(mails.map((m) => m.to_email).sort()).toEqual([`ann.rep${stamp}@example.com`, `mia.rep${stamp}@example.com`, `raj.rep${stamp}@example.com`]);
      expect(mails[0].subject).toBe('Monday numbers · 29 Dec 2026 to 04 Jan 2027');
      expect(mails[0].status).toBe('queued');
      // Next Monday is a new slot. More than six hours late is skipped, so a restart sends no backlog.
      expect(await schedules.sweep(new Date('2027-01-11T16:00:00+05:30'))).toBe(0);
      expect(await schedules.sweep(monday9('2027-01-11'))).toBe(1);
      mails = await outbox(s.id);
      expect(mails).toHaveLength(6);
      const runs = (await admin.query(`SELECT slot, status, recipients FROM report_runs WHERE schedule_id = $1 ORDER BY slot`, [s.id])).rows;
      expect(runs).toEqual([{ slot: '2027-01-04T09:00', status: 'sent', recipients: 3 }, { slot: '2027-01-11T09:00', status: 'sent', recipients: 3 }]);
      await schedules.remove(who(ann), s.id);
    });

    it('two sweeps at once send the slot once', async () => {
      const s = await as(ann, () => schedules.create(who(ann), { name: 'Race', report: 'dashboard', weekday: 1, send_time: '09:00', recipient_ids: [ann] }));
      const results = await Promise.all([schedules.sweep(monday9('2027-01-18')), schedules.sweep(monday9('2027-01-18'))]);
      expect(results.reduce((a, b) => a + b, 0)).toBe(1);
      expect(await outbox(s.id)).toHaveLength(1);
      expect((await outbox(s.id))[0].html).toContain('open pipeline');
      await schedules.remove(who(ann), s.id);
    });

    it('computes the numbers as the schedule\'s owner sees them', async () => {
      const own = await as(raj, () => schedules.create(who(raj), { name: 'Raj weekly', report: 'people', period: 'this_fy', weekday: 1, send_time: '09:00', recipient_ids: [raj] }));
      const all = await as(ann, () => schedules.create(who(ann), { name: 'Ann weekly', report: 'people', period: 'this_fy', weekday: 1, send_time: '09:00', recipient_ids: [ann] }));
      expect(await schedules.sweep(monday9('2027-01-25'))).toBe(2);
      const rajMail = (await outbox(own.id))[0].html as string;
      const annMail = (await outbox(all.id))[0].html as string;
      expect(rajMail).toContain(`raj.rep${stamp}`);
      expect(rajMail).not.toContain(`ann.rep${stamp}`);
      expect(annMail).toContain(`raj.rep${stamp}`);
      expect(annMail).toContain(`ann.rep${stamp}`);
      await schedules.remove(who(ann), all.id);
      await as(raj, () => schedules.remove(who(raj), own.id));
    });

    it('does not send for an owner who left, or to recipients who left', async () => {
      const s = await as(ann, () => schedules.create(who(ann), { name: 'Leavers', report: 'leads_funnel', weekday: 1, send_time: '09:00', recipient_ids: [ann, raj] }));
      await admin.query(`UPDATE memberships SET status = 'deactivated' WHERE user_id = $1 AND tenant_id = $2`, [raj, tenant]);
      expect(await schedules.sweep(monday9('2027-02-01'))).toBe(1);
      expect((await outbox(s.id)).map((m) => m.to_email)).toEqual([`ann.rep${stamp}@example.com`]);
      await admin.query(`UPDATE memberships SET status = 'active' WHERE user_id = $1 AND tenant_id = $2`, [raj, tenant]);
      await admin.query(`UPDATE memberships SET status = 'deactivated' WHERE user_id = $1 AND tenant_id = $2`, [ann, tenant]);
      expect(await schedules.sweep(monday9('2027-02-08'))).toBe(0);
      await admin.query(`UPDATE memberships SET status = 'active' WHERE user_id = $1 AND tenant_id = $2`, [ann, tenant]);
      await schedules.remove(who(ann), s.id);
    });

    it('does not send a slot from before the schedule existed', async () => {
      const s = await as(ann, () => schedules.create(who(ann), { name: 'Fresh', report: 'sales_plan', weekday: 1, send_time: '09:00', recipient_ids: [ann] }));
      // Today in the real world is after this Monday, so the slot is older than the schedule.
      expect(await schedules.sweep(monday9('2026-01-05'))).toBe(0);
      await schedules.remove(who(ann), s.id);
    });

    it('keeps a failed send as a failed run, and "send now" works outside the slot', async () => {
      const s = await as(ann, () => schedules.create(who(ann), { name: 'Funnel', report: 'deals_funnel', weekday: 1, send_time: '09:00', recipient_ids: [ann] }));
      const r = await as(ann, () => schedules.sendNow(who(ann), s.id, monday9('2027-03-03')));
      expect(r).toMatchObject({ status: 'sent', recipients: 1 });
      const mail = (await outbox(s.id))[0];
      expect(mail.html).toContain('Conversion funnel');
      expect(mail.html).toContain('Talking');
      const broken = new SchedulesService(db, funnels, reports, { send: vi.fn().mockRejectedValue(new Error('provider down')) } as any);
      const f = await as(ann, () => broken.sendNow(who(ann), s.id, monday9('2027-03-04')));
      expect(f).toMatchObject({ status: 'failed', recipients: 0, error: 'provider down' });
      await schedules.remove(who(ann), s.id);
    });

    it('checks who may create and see schedules', async () => {
      await expect(as(raj, () => schedules.create(who(raj), { name: 'To all', report: 'people', weekday: 1, send_time: '09:00', recipient_ids: [ann] }))).rejects.toThrow(/CRM settings/);
      await expect(as(ann, () => schedules.create(who(ann), { name: 'Bad', report: 'people', weekday: 8, send_time: '09:00' }))).rejects.toThrow(/day of the week/);
      await expect(as(ann, () => schedules.create(who(ann), { name: 'Bad', report: 'people', weekday: 1, send_time: '25:00' }))).rejects.toThrow(/09:00/);
      await expect(as(ann, () => schedules.create(who(ann), { name: 'Bad', report: 'nope', weekday: 1, send_time: '09:00' }))).rejects.toThrow(/Choose a report/);
      const mine = await as(raj, () => schedules.create(who(raj), { name: 'Mine', report: 'people', weekday: 2, send_time: '18:30', recipient_ids: [raj] }));
      const annsOwn = await as(ann, () => schedules.create(who(ann), { name: 'Private', report: 'people', weekday: 2, send_time: '18:30', recipient_ids: [ann] }));
      // Raj sees only his own; the owner (CRM settings right) sees both.
      expect((await as(raj, () => schedules.list(who(raj)))).schedules.map((x: any) => x.name)).toEqual(['Mine']);
      expect((await as(ann, () => schedules.list(who(ann)))).schedules.map((x: any) => x.name).sort()).toEqual(['Mine', 'Private']);
      await expect(as(raj, () => schedules.update(who(raj), annsOwn.id, { name: 'Hijack' }))).rejects.toThrow(/not found/i);
      await expect(as(raj, () => schedules.outbox(who(raj)))).rejects.toThrow(/permission/);
      // The company's limit.
      const ids: string[] = [];
      for (let i = 0; i < 18; i++) ids.push((await as(ann, () => schedules.create(who(ann), { name: `Filler ${i}`, report: 'people', weekday: 3, send_time: '10:00', recipient_ids: [ann] }))).id);
      await expect(as(ann, () => schedules.create(who(ann), { name: 'One too many', report: 'people', weekday: 3, send_time: '10:00', recipient_ids: [ann] }))).rejects.toMatchObject({ status: 402 });
      await admin.query(`DELETE FROM report_schedules WHERE tenant_id = $1`, [tenant]);
      void mine;
    });

    it('keeps schedules and outbox messages inside their company', async () => {
      const s = await as(ann, () => schedules.create(who(ann), { name: 'Isolated', report: 'people', weekday: 1, send_time: '09:00', recipient_ids: [ann] }));
      await schedules.sweep(monday9('2027-03-01'));
      const sneaky = await db.query(`SELECT count(*)::int AS n FROM report_outbox`, [], { tenantId: other, userId: ann });
      expect(sneaky.rows[0].n).toBe(0);
      expect((await db.query(`SELECT count(*)::int AS n FROM report_schedules`, [], { tenantId: other, userId: ann })).rows[0].n).toBe(0);
      expect((await db.query(`SELECT count(*)::int AS n FROM sales_targets`, [], { tenantId: other, userId: ann })).rows[0].n).toBe(0);
      await schedules.remove(who(ann), s.id);
    });
  });

  describe('large companies', () => {
    it('answers every report quickly with 10,000 leads and 10,000 deals with history', async () => {
      const big = (await admin.query(`INSERT INTO tenants (name) VALUES ('Reports Big') RETURNING id`)).rows[0].id as string;
      const owner = (await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x') RETURNING id`, [`big.rep${stamp}@example.com`])).rows[0].id as string;
      try {
        await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $2, 'owner')`, [owner, big]);
        // Triggers (history, counters) would make setting up 40,000 rows slow; the reports read the rows, not the triggers.
        await admin.query(`SET session_replication_role = replica`);
        const p = (await admin.query(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Big', true) RETURNING id`, [big])).rows[0].id as string;
        const st = (await admin.query(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'A', 1, 0, '[]'), ($1, 'B', 2, 0, '[]'), ($1, 'C', 3, 0, '[]') RETURNING id`, [p])).rows.map((r) => r.id as string);
        await admin.query(`INSERT INTO leads (tenant_id, name, status, owner_id, created_at) SELECT $1, 'Lead ' || g, CASE g % 4 WHEN 0 THEN 'new' WHEN 1 THEN 'contacted' WHEN 2 THEN 'qualified' ELSE 'converted' END, $2, '2027-01-01'::timestamptz + (g % 28) * interval '1 day' FROM generate_series(1, 10000) g`, [big, owner]);
        await admin.query(
          `INSERT INTO lead_activities (tenant_id, lead_id, activity_type, old_value, new_value, created_at)
           SELECT tenant_id, id, 'status_change', 'new', 'contacted', created_at + interval '1 hour' FROM leads WHERE tenant_id = $1 AND status <> 'new'
           UNION ALL SELECT tenant_id, id, 'status_change', 'contacted', 'qualified', created_at + interval '2 hours' FROM leads WHERE tenant_id = $1 AND status IN ('qualified', 'converted')
           UNION ALL SELECT tenant_id, id, 'converted', 'qualified', 'converted', created_at + interval '3 hours' FROM leads WHERE tenant_id = $1 AND status = 'converted'`,
          [big]
        );
        await admin.query(`INSERT INTO deals (tenant_id, pipeline_id, stage_id, name, owner_id, value, status, status_updated_at, created_at)
          SELECT $1, $2, ($3::uuid[])[1 + g % 3], 'Deal ' || g, $4, 100000, CASE g % 4 WHEN 0 THEN 'won' WHEN 1 THEN 'lost' ELSE 'open' END, '2027-01-01'::timestamptz + (g % 28) * interval '1 day' + interval '5 hours', '2027-01-01'::timestamptz + (g % 28) * interval '1 day' FROM generate_series(1, 10000) g`, [big, p, st, owner]);
        await admin.query(
          `INSERT INTO deal_activities (tenant_id, deal_id, activity_type, old_value, new_value, created_at)
           SELECT tenant_id, id, 'stage_change', ($2::uuid[])[1]::text, stage_id::text, created_at + interval '1 hour' FROM deals WHERE tenant_id = $1 AND stage_id <> ($2::uuid[])[1]
           UNION ALL SELECT tenant_id, id, 'status_change', 'open', status, status_updated_at FROM deals WHERE tenant_id = $1 AND status <> 'open'`,
          [big, st]
        );
        await admin.query(`RESET session_replication_role`);
        await admin.query('ANALYZE leads; ANALYZE deals; ANALYZE lead_activities; ANALYZE deal_activities');
        const w = who(owner, big);
        const range = { from: '2027-01-01', to: '2027-02-28' };
        const run = async <T>(fn: () => Promise<T>) => requestWho.run(w, fn);
        for (const kind of ['leads', 'deals'] as const) {
          for (const mode of ['classic', 'conversion'] as const) {
            const f = await run(() => funnels.funnel(w, { kind, mode, ...range }));
            expect(f.stages.length).toBe(kind === 'leads' ? 3 : 3);
            if (mode === 'conversion') {
              // Half the leads and half the deals are closed; every closed one is counted once.
              expect(f.won.count + f.lost.count).toBe(kind === 'leads' ? 2500 : 5000);
              expect(f.stages[0].count).toBe(f.won.count + f.lost.count);
            } else {
              expect(f.stages[0].count).toBeGreaterThan(0);
            }
          }
        }
        const people = await run(() => reports.people(w, range));
        expect(people.rows).toHaveLength(1);
        expect(people.rows[0]).toMatchObject({ leads_new: 10000, deals_new: 10000, deals_won: 2500, deals_lost: 2500, leads_converted: 2500 });
        const plan = await run(() => reports.salesPlan(w, { from: '2027-01', to: '2027-02' }));
        expect(plan.rows.reduce((a, r) => a + r.actual_deals, 0)).toBe(2500);
      } finally {
        // Cascading 40,000 rows through every foreign key takes half a minute; this company's rows have nothing else hanging off them.
        // One connection, so the setting holds for these deletes and is put back before the connection is used again.
        const c = await admin.connect();
        try {
          await c.query(`SET session_replication_role = replica`);
          for (const t of ['lead_activities', 'deal_activities', 'leads', 'deals']) await c.query(`DELETE FROM ${t} WHERE tenant_id = $1`, [big]);
        } finally {
          await c.query(`RESET session_replication_role`);
          c.release();
        }
        await admin.query('DELETE FROM tenants WHERE id = $1', [big]);
        await admin.query('DELETE FROM users WHERE id = $1', [owner]);
      }
    }, 120000);
  });
});
