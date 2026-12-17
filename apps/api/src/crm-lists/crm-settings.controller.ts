import { BadRequestException, Body, Controller, Get, Put, UseGuards, Request as NestRequest } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { requireRight } from '../common/access.js';
import { DatabaseService } from '../database/database.service.js';

/** The company's CRM settings. Everyone reads them; people with the "CRM settings" right change them. */
export const CRM_SETTING_DEFAULTS = { repeat_sales: true, planned_window_minutes: 15 };

@Controller('crm-settings')
@UseGuards(AuthGuard)
export class CrmSettingsController {
  constructor(private db: DatabaseService) {}

  @Get()
  async get(@NestRequest() req: any) {
    const r = await this.db.query(`SELECT repeat_sales, planned_window_minutes FROM crm_settings`, [], { tenantId: req.tenantId });
    return { ...CRM_SETTING_DEFAULTS, ...(r.rows[0] ?? {}) };
  }

  @Put()
  async save(@NestRequest() req: any, @Body() body: any) {
    await requireRight(this.db, req, 'crm_settings', 'change CRM settings');
    // repeat_sales (CRM-30): a known client's new enquiry becomes a repeat lead, or goes to their open deal or lead.
    // planned_window_minutes (CRM-32): how soon a to-do must be due to count as "planned" (due now).
    const repeat = body?.repeat_sales;
    const window = body?.planned_window_minutes;
    if (repeat === undefined && window === undefined) throw new BadRequestException('Nothing to change');
    if (repeat !== undefined && typeof repeat !== 'boolean') throw new BadRequestException('repeat_sales must be true or false');
    if (window !== undefined && (!Number.isInteger(window) || window < 1 || window > 1440)) {
      throw new BadRequestException('planned_window_minutes must be a whole number of minutes from 1 to 1440');
    }
    const r = await this.db.query(
      `INSERT INTO crm_settings (tenant_id, repeat_sales, planned_window_minutes) VALUES ($1, COALESCE($2, true), COALESCE($3, 15))
       ON CONFLICT (tenant_id) DO UPDATE SET repeat_sales = COALESCE($2, crm_settings.repeat_sales),
         planned_window_minutes = COALESCE($3, crm_settings.planned_window_minutes), updated_at = now()
       RETURNING repeat_sales, planned_window_minutes`,
      [req.tenantId, repeat ?? null, window ?? null],
      { tenantId: req.tenantId, userId: req.userId }
    );
    return { ...CRM_SETTING_DEFAULTS, ...r.rows[0] };
  }
}
