import { BadRequestException, Body, Controller, Get, Put, UseGuards, Request as NestRequest } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { requireRight } from '../common/access.js';
import { REPEAT_SCENARIOS } from '../leads/repeat-scenario.js';
import { DatabaseService } from '../database/database.service.js';

/** The company's CRM settings. Everyone reads them; people with the "CRM settings" right change them. */
export const CRM_SETTING_DEFAULTS = { repeat_sales: true, repeat_scenario: 'open', planned_window_minutes: 15, crm_mode: 'classic', allow_free_product_lines: true, quote_valid_days: null as number | null, auto_merge_duplicates: false, deal_cycle_days: null as number | null, close_date_on_finish: false, default_lead_view: 'list', default_deal_view: 'board', default_invoice_view: 'list', close_on_convert: [] as string[], relative_times: false, hide_status_days: null as number | null, name_format: 'first_last' };
const COLUMNS = 'repeat_sales, repeat_scenario, planned_window_minutes, crm_mode, allow_free_product_lines, quote_valid_days, auto_merge_duplicates, deal_cycle_days, close_date_on_finish, default_lead_view, default_deal_view, default_invoice_view, close_on_convert, relative_times, hide_status_days, name_format';

@Controller('crm-settings')
@UseGuards(AuthGuard)
export class CrmSettingsController {
  constructor(private db: DatabaseService) {}

  @Get()
  async get(@NestRequest() req: any) {
    const r = await this.db.query(`SELECT ${COLUMNS} FROM crm_settings`, [], { tenantId: req.tenantId });
    return { ...CRM_SETTING_DEFAULTS, ...(r.rows[0] ?? {}) };
  }

  @Put()
  async save(@NestRequest() req: any, @Body() body: any) {
    await requireRight(this.db, req, 'crm_settings', 'change CRM settings');
    // repeat_sales (CRM-30): a known client's new enquiry becomes a repeat lead, or goes to their open deal or lead.
    // planned_window_minutes (CRM-32): how soon a to-do must be due to count as "planned" (due now).
    const repeat = body?.repeat_sales;
    // repeat_scenario: what happens while repeat_sales is off (see leads/repeat-scenario.ts).
    const scenario = body?.repeat_scenario;
    if (scenario !== undefined && !(REPEAT_SCENARIOS as readonly unknown[]).includes(scenario)) throw new BadRequestException('repeat_scenario must be open, legacy or off');
    const window = body?.planned_window_minutes;
    // crm_mode (CRM-38): work with leads (classic), or without them, where every enquiry becomes a deal with a contact (simple).
    const mode = body?.crm_mode;
    // allow_free_product_lines (CRM-09): may a product line be typed in, or must every line be a catalogue product?
    const free = body?.allow_free_product_lines;
    if (free !== undefined && typeof free !== 'boolean') throw new BadRequestException('allow_free_product_lines must be true or false');
    // quote_valid_days (CRM-39): a new quote is valid until its date plus this many days. Null means no date.
    const valid = body?.quote_valid_days;
    // auto_merge_duplicates (CRM-22): the search for duplicates merges contacts and companies that are the same in everything.
    const auto = body?.auto_merge_duplicates;
    if (auto !== undefined && typeof auto !== 'boolean') throw new BadRequestException('auto_merge_duplicates must be true or false');
    // deal_cycle_days: a new deal without an expected close date gets today plus this many days. Null means none.
    const cycle = body?.deal_cycle_days;
    // close_date_on_finish: winning or losing a deal sets its close date to that day.
    const finish = body?.close_date_on_finish;
    if (finish !== undefined && typeof finish !== 'boolean') throw new BadRequestException('close_date_on_finish must be true or false');
    if (cycle !== undefined && cycle !== null && (!Number.isInteger(cycle) || cycle < 1 || cycle > 730)) {
      throw new BadRequestException('deal_cycle_days must be a whole number of days from 1 to 730, or null for no date');
    }
    // How lists open (default_*_view), and which planned activities a conversion marks done (close_on_convert).
    const views = (['default_lead_view', 'default_deal_view', 'default_invoice_view'] as const).map((f) => {
      const v = body?.[f];
      if (v !== undefined && v !== 'list' && v !== 'board') throw new BadRequestException(`${f} must be list or board`);
      return (v ?? null) as string | null;
    });
    const closing = body?.close_on_convert;
    if (closing !== undefined && (!Array.isArray(closing) || closing.some((x) => !['call', 'meeting', 'todo', 'email'].includes(x)))) {
      throw new BadRequestException('close_on_convert lists any of call, meeting, todo and email');
    }
    const relative = body?.relative_times;
    if (relative !== undefined && typeof relative !== 'boolean') throw new BadRequestException('relative_times must be true or false');
    // hide_status_days: null means an overdue mark never goes away on its own.
    const hide = body?.hide_status_days;
    if (hide !== undefined && hide !== null && ![30, 60, 90].includes(hide)) throw new BadRequestException('hide_status_days must be 30, 60, 90 or null');
    // name_format (CRM-28): how a person's name is written on screen; the stored name stays.
    const names = body?.name_format;
    if (names !== undefined && !['first_last', 'salutation_last', 'last_first'].includes(names)) throw new BadRequestException('name_format must be first_last, salutation_last or last_first');
    const listsChanged = names !== undefined || closing !== undefined || relative !== undefined || hide !== undefined || views.some((v) => v !== null);
    if (!listsChanged && cycle === undefined && finish === undefined && repeat === undefined && scenario === undefined && window === undefined && mode === undefined && free === undefined && valid === undefined && auto === undefined) throw new BadRequestException('Nothing to change');
    if (valid !== undefined && valid !== null && (!Number.isInteger(valid) || valid < 1 || valid > 365)) {
      throw new BadRequestException('quote_valid_days must be a whole number of days from 1 to 365, or null for no date');
    }
    if (mode !== undefined && mode !== 'classic' && mode !== 'simple') throw new BadRequestException('crm_mode must be classic or simple');
    if (repeat !== undefined && typeof repeat !== 'boolean') throw new BadRequestException('repeat_sales must be true or false');
    if (window !== undefined && (!Number.isInteger(window) || window < 1 || window > 1440)) {
      throw new BadRequestException('planned_window_minutes must be a whole number of minutes from 1 to 1440');
    }
    // Saved on their own, after the row is sure to exist.
    if (listsChanged) {
      await this.db.query(`INSERT INTO crm_settings (tenant_id) VALUES ($1) ON CONFLICT (tenant_id) DO NOTHING`, [req.tenantId], { tenantId: req.tenantId, userId: req.userId });
      await this.db.query(
        `UPDATE crm_settings SET default_lead_view = COALESCE($2, default_lead_view), default_deal_view = COALESCE($3, default_deal_view),
                default_invoice_view = COALESCE($4, default_invoice_view), close_on_convert = COALESCE($5::text[], close_on_convert),
                relative_times = COALESCE($6, relative_times), hide_status_days = CASE WHEN $8::boolean THEN $7::int ELSE hide_status_days END, name_format = COALESCE($9, name_format), updated_at = now() WHERE tenant_id = $1`,
        [req.tenantId, ...views, closing === undefined ? null : [...new Set(closing)], relative ?? null, hide ?? null, hide !== undefined, names ?? null],
        { tenantId: req.tenantId, userId: req.userId }
      );
    }
    const r = await this.db.query(
      `INSERT INTO crm_settings (tenant_id, repeat_sales, planned_window_minutes, crm_mode, allow_free_product_lines, quote_valid_days, repeat_scenario, auto_merge_duplicates, deal_cycle_days, close_date_on_finish)
       VALUES ($1, COALESCE($2, true), COALESCE($3, 15), COALESCE($4, 'classic'), COALESCE($5, true), $6::int, COALESCE($8, 'open'), COALESCE($9, false), $10::int, COALESCE($12, false))
       ON CONFLICT (tenant_id) DO UPDATE SET repeat_sales = COALESCE($2, crm_settings.repeat_sales), repeat_scenario = COALESCE($8, crm_settings.repeat_scenario),
         planned_window_minutes = COALESCE($3, crm_settings.planned_window_minutes), crm_mode = COALESCE($4, crm_settings.crm_mode),
         allow_free_product_lines = COALESCE($5, crm_settings.allow_free_product_lines),
         quote_valid_days = CASE WHEN $7::boolean THEN $6::int ELSE crm_settings.quote_valid_days END, auto_merge_duplicates = COALESCE($9, crm_settings.auto_merge_duplicates),
         deal_cycle_days = CASE WHEN $11::boolean THEN $10::int ELSE crm_settings.deal_cycle_days END, close_date_on_finish = COALESCE($12, crm_settings.close_date_on_finish), updated_at = now()
       RETURNING ${COLUMNS}`,
      // The value after the validity says whether the validity was sent at all: sent as null, it is cleared.
      [req.tenantId, repeat ?? null, window ?? null, mode ?? null, free ?? null, valid ?? null, valid !== undefined, scenario ?? null, auto ?? null, cycle ?? null, cycle !== undefined, finish ?? null],
      { tenantId: req.tenantId, userId: req.userId }
    );
    return { ...CRM_SETTING_DEFAULTS, ...r.rows[0] };
  }
}
