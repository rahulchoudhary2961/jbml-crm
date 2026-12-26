import { randomUUID } from 'node:crypto';
import { BadRequestException, ForbiddenException, HttpException, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { crmLevel, requireCan, withCompanyWide } from '../common/access.js';
import { cleanPoints, emailNorms, phoneNorms, type Point } from '../common/contact-points.js';
import { parseGstin } from '../common/gst.js';
import { amountCell, cachedReads, cell, cut, dayCell, listCell, ownerFinder, sheetRows } from '../common/sheet.js';
import { CustomFieldsService, requiredLabels } from '../custom-fields/custom-fields.service.js';
import { DatabaseService } from '../database/database.service.js';
import { same, sheetClients } from '../common/sheet-clients.js';
import { missingRequired, requiredMessage } from './deals.service.js';

type Ctx = { tenantId: string; userId: string };
type Stage = { id: string; name: string; win_probability: number | null; required_fields: string[] | null };
type Pipeline = { id: string; name: string; is_default: boolean; import: boolean; add: boolean; stages: Stage[] };
type Status = 'open' | 'won' | 'lost';

const bad = (message: string) => new BadRequestException(message);
const TODAY = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

/**
 * Adds deals from a sheet (CRM-01, CRM-34), after Bitrix24's deal import. The pipeline and stage go by their names, the client by phone,
 * email or GSTIN before the name, the owner by email or name. Each row follows the rules of the form: the right to import into and add to
 * its pipeline, what its stage and the company's own fields need, and where the person's role may put a new deal. A row that breaks one
 * is named with the reason, and the rest go in.
 */
@Injectable()
export class DealImportService {
  private cf: CustomFieldsService;
  constructor(private db: DatabaseService, cf?: CustomFieldsService) {
    this.cf = cf ?? new CustomFieldsService(db);
  }

  async importRows(ctx: Ctx, body: { rows?: unknown; skip_existing?: unknown; pipeline_id?: unknown; create_clients?: unknown }) {
    await requireCan(this.db, ctx, 'deal', 'import', 'You do not have permission to import deals');
    await requireCan(this.db, ctx, 'deal', 'add');
    const rows = sheetRows(body);
    const create = body?.create_clients !== false;
    const mayAdd = { contact: (await crmLevel(this.db, ctx, 'contact', 'add')) !== 'none', company: (await crmLevel(this.db, ctx, 'company', 'add')) !== 'none' };

    return this.db.transaction(async (client) => {
      const pipelines = (await client.query(
        `SELECT p.id, p.name, p.is_default,
                p.id IN (SELECT l.pipeline_id FROM crm_deal_levels('import') l WHERE l.level <> 'none') AS import,
                p.id IN (SELECT l.pipeline_id FROM crm_deal_levels('add') l WHERE l.level <> 'none') AS add,
                COALESCE((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'win_probability', s.win_probability, 'required_fields', s.required_fields) ORDER BY s.position)
                            FROM pipeline_stages s WHERE s.pipeline_id = p.id), '[]') AS stages
           FROM pipelines p ORDER BY p.is_default DESC, p.created_at, p.id`
      )).rows as Pipeline[];
      if (!pipelines.length) throw bad('Add a pipeline first');
      const usual = body?.pipeline_id ? pipelines.find((p) => p.id === body.pipeline_id) : pipelines[0];
      if (!usual) throw bad('That pipeline does not exist');

      const defs = await this.cf.defs(ctx.tenantId, 'deal', client);
      const needs = { contact: requiredLabels(await this.cf.defs(ctx.tenantId, 'contact', client), {}, null, ctx.userId), company: requiredLabels(await this.cf.defs(ctx.tenantId, 'company', client), {}, null, ctx.userId) };
      const currencies = new Map((await client.query(`SELECT code, decimals, is_active FROM crm_currencies`)).rows.map((r) => [r.code as string, { decimals: Number(r.decimals), active: r.is_active as boolean }]));
      const findOwner = await ownerFinder(client);
      const q = cachedReads(client);

      const clients = await sheetClients(client, rows);
      const errors: { row: number; message: string }[] = [];
      const good: Record<string, any>[] = [];
      for (const [i, r] of rows.entries()) {
        const row = i + 2;
        try {
          const name = cut(cell(r?.name), 200);
          if (!name) throw bad('Deal is empty');
          const { pipeline, stage, status } = this.place(pipelines, usual, cell(r?.pipeline), cell(r?.stage), cell(r?.status));
          if (!pipeline.import) throw new ForbiddenException(`You do not have permission to import deals into “${pipeline.name}”`);
          if (!pipeline.add) throw new ForbiddenException(`You do not have permission to add deals to “${pipeline.name}”`);

          const code = cell(r?.currency).toUpperCase() || 'INR';
          const currency = code === 'INR' ? { decimals: 2, active: true } : currencies.get(code);
          if (!currency) throw bad(`${code.slice(0, 10)} is not one of your currencies. Add it in Settings → Currencies.`);
          if (!currency.active) throw bad(`${code} is switched off in Settings → Currencies`);
          // Our export has the amount twice: in rupees, and in the deal's own currency. The second one is the deal's.
          const value = amountCell(cell(r?.value_in_currency) || r?.value, 'Value', currency.decimals);
          const owner = cell(r?.owner) ? findOwner(cell(r.owner)) : ctx.userId;
          const close = dayCell(r?.expected_close, 'Expected close');
          const created = dayCell(r?.created, 'Created');
          const closed = dayCell(r?.closed, 'Closed on');
          if (created && created > TODAY()) throw bad('Created: that day is still to come');
          if (closed && closed > TODAY()) throw bad('Closed on: that day is still to come');
          if (created && closed && closed < created) throw bad('Closed on is before Created');
          const win = cell(r?.win).replace('%', '').trim();
          if (win && !(/^\d{1,3}$/.test(win) && Number(win) <= 100)) throw bad('Win % must be 0 to 100');

          const found = clients.find(r, { create, mayAdd, needs });
          const { custom } = await this.cf.clean(ctx, 'deal', r?.custom ?? {}, { lenient: true, enforce: true, stageKey: stage?.id ?? null, q, defs });
          if (stage) {
            const missing = missingRequired(stage.required_fields, { value, expected_close_date: close, contact_id: found.contact_id, owner_id: owner });
            if (missing.length) throw bad(requiredMessage(missing, stage.name));
          }
          found.keep();
          good.push({
            row, id: randomUUID(), name, description: cut(cell(r?.description), 5000) || null, pipeline_id: pipeline.id, stage_id: stage?.id ?? null, value, currency: code,
            win_probability: status === 'won' ? 100 : status === 'lost' ? 0 : win ? Number(win) : (stage?.win_probability ?? 0),
            owner_id: owner, expected_close_date: close, contact_id: found.contact_id, company_id: found.company_id, source: cut(cell(r?.source), 200) || null,
            deal_type: cut(cell(r?.deal_type), 50) || null, status, lost_reason: status === 'lost' ? cut(cell(r?.lost_reason), 1000) || null : null, custom,
            // A day of the sheet is noon in India, or now for today, so that it is the same day everywhere and never still to come.
            created_at: created && created < TODAY() ? `${created}T12:00:00+05:30` : null,
            closed_at: status === 'open' ? null : closed && closed < TODAY() ? `${closed}T12:00:00+05:30` : null,
          });
        } catch (err) {
          if (!(err instanceof HttpException)) throw err;
          errors.push({ row, message: err.message });
        }
      }

      // The same sheet brought in twice: a deal with this name for the same client is left out, unless the person says otherwise.
      const skipped: { row: number; name: string }[] = [];
      let add = good;
      if (body?.skip_existing !== false && good.length) {
        const key = (d: Record<string, any>) => `${same(d.name as string)}|${d.contact_id ?? ''}|${d.company_id ?? ''}`;
        const here = new Set((await withCompanyWide(client, () => client.query(
          `SELECT name, contact_id, company_id FROM deals WHERE lower(name) = ANY($1::text[])`, [[...new Set(good.map((d) => (d.name as string).toLowerCase()))]]
        ))).rows.map(key));
        add = good.filter((d) => {
          if (!here.has(key(d))) return true;
          skipped.push({ row: d.row, name: d.name });
          return false;
        });
      }

      const made = await clients.write(client, ctx, add);
      const refused = await this.write(client, ctx, add);
      errors.push(...refused);
      errors.sort((a, b) => a.row - b.row);
      const count = (n: number, one: string, many: string) => `${n.toLocaleString('en-IN')} new ${n === 1 ? one : many}`;
      const parts = [made.contacts && count(made.contacts, 'contact', 'contacts'), made.companies && count(made.companies, 'company', 'companies')].filter(Boolean);
      return {
        created: add.length - refused.length, contacts_created: made.contacts, companies_created: made.companies, skipped, errors,
        ...(parts.length ? { note: `Added ${parts.join(' and ')} for them.` } : {}),
      };
    }, ctx).then(async (res) => {
      if (res.contacts_created + res.companies_created >= 200) await this.db.query(`SELECT crm_analyze_people()`, [], { tenantId: ctx.tenantId });
      return res;
    });
  }

  /** The pipeline, stage and status a row names. "Won" and "Lost" may be in the Stage column too, as on the board. */
  private place(pipelines: Pipeline[], usual: Pipeline, pipelineText: string, stageText: string, statusText: string): { pipeline: Pipeline; stage: Stage | null; status: Status } {
    let pipeline = usual;
    if (pipelineText) {
      const found = pipelines.filter((p) => same(p.name) === same(pipelineText));
      if (!found.length) throw bad(`There is no pipeline called “${pipelineText.slice(0, 60)}”`);
      if (found.length > 1) throw bad(`${found.length} pipelines are called “${pipelineText.slice(0, 60)}”. Give them different names first`);
      pipeline = found[0];
    }
    const statusOf = (t: string): Status | null => (/^(won|deal won|closed won)$/i.test(t) ? 'won' : /^(lost|deal lost|closed lost)$/i.test(t) ? 'lost' : null);
    let status: Status = 'open';
    if (statusText && !/^(open|in progress|active)$/i.test(statusText)) {
      const s = statusOf(statusText);
      if (!s) throw bad(`Status: “${statusText.slice(0, 40)}” must be Open, Won or Lost`);
      status = s;
    }
    let stage: Stage | null = pipeline.stages[0] ?? null;
    if (stageText) {
      const named = pipeline.stages.find((s) => same(s.name) === same(stageText));
      const closing = named ? null : statusOf(stageText);
      if (named) stage = named;
      else if (closing) {
        if (statusText && status !== closing) throw bad(`The stage says ${closing} and the status ${status}`);
        status = closing;
        if (closing === 'won') stage = pipeline.stages.at(-1) ?? null;
      } else throw bad(`There is no stage called “${stageText.slice(0, 60)}” in “${pipeline.name}”`);
    }
    return { pipeline, stage, status };
  }

  /** Writes the deals company-wide (a sheet may give them to colleagues) and returns the rows the person's role stops at their stage. */
  private async write(client: PoolClient, ctx: Ctx, deals: Record<string, any>[]) {
    const refused: { row: number; message: string }[] = [];
    const insert = async (part: Record<string, any>[]) => {
      await client.query(
        `INSERT INTO deals (id, tenant_id, name, description, pipeline_id, stage_id, value, currency, win_probability, owner_id, expected_close_date, contact_id, company_id,
                            source, deal_type, status, lost_reason, custom, created_at, status_updated_at)
         SELECT x.id, $1, x.name, x.description, x.pipeline_id, x.stage_id, x.value, x.currency, x.win_probability, x.owner_id, x.expected_close_date, x.contact_id, x.company_id,
                x.source, x.deal_type, x.status, x.lost_reason, x.custom, COALESCE(x.created_at, x.closed_at, now()),
                CASE WHEN x.status <> 'open' THEN COALESCE(x.closed_at, now()) END
           FROM jsonb_to_recordset($2::jsonb) AS x(id uuid, name text, description text, pipeline_id uuid, stage_id uuid, value bigint, currency text, win_probability int, owner_id uuid,
                expected_close_date date, contact_id uuid, company_id uuid, source text, deal_type text, status text, lost_reason text, custom jsonb, created_at timestamptz, closed_at timestamptz)`,
        [ctx.tenantId, JSON.stringify(part)]
      );
      await client.query(
        `INSERT INTO deal_activities (tenant_id, deal_id, activity_type, new_value, user_id, created_at)
         SELECT $1, d.id, 'created', d.name, $3, d.created_at FROM deals d WHERE d.id = ANY($2::uuid[])`,
        [ctx.tenantId, part.map((d) => d.id), ctx.userId]
      );
    };
    await withCompanyWide(client, async () => {
      for (let i = 0; i < deals.length; i += 500) {
        const part = deals.slice(i, i + 500);
        const attempt = async (p: Record<string, any>[]): Promise<string | null> => {
          await client.query('SAVEPOINT deal_import');
          try {
            await insert(p);
            await client.query('RELEASE SAVEPOINT deal_import');
            return null;
          } catch (err) {
            await client.query('ROLLBACK TO SAVEPOINT deal_import');
            // The role's own rule about putting a new deal straight into a stage (crm_guard_move) says so in words.
            const e = err as { code?: string; where?: string; message?: string };
            if (e.code === '42501' && /crm_guard_/.test(e.where ?? '')) return e.message ?? 'Your role does not allow this';
            throw err;
          }
        };
        if ((await attempt(part)) === null) continue;
        for (const d of part) {
          const message = await attempt([d]);
          if (message) refused.push({ row: d.row, message });
        }
      }
    });
    return refused;
  }
}
