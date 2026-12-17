import { BadRequestException, Body, Controller, Get, Put, UseGuards, Request as NestRequest } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { requireRight } from '../common/access.js';
import { DatabaseService } from '../database/database.service.js';

/** The company's CRM settings. Everyone reads them; people with the "CRM settings" right change them. */
export const CRM_SETTING_DEFAULTS = { repeat_sales: true };

@Controller('crm-settings')
@UseGuards(AuthGuard)
export class CrmSettingsController {
  constructor(private db: DatabaseService) {}

  @Get()
  async get(@NestRequest() req: any) {
    const r = await this.db.query(`SELECT repeat_sales FROM crm_settings`, [], { tenantId: req.tenantId });
    return { ...CRM_SETTING_DEFAULTS, ...(r.rows[0] ?? {}) };
  }

  @Put()
  async save(@NestRequest() req: any, @Body() body: any) {
    await requireRight(this.db, req, 'crm_settings', 'change CRM settings');
    // repeat_sales (CRM-30): a known client's new enquiry becomes a repeat lead, or goes to their open deal or lead.
    if (typeof body?.repeat_sales !== 'boolean') throw new BadRequestException('repeat_sales must be true or false');
    const r = await this.db.query(
      `INSERT INTO crm_settings (tenant_id, repeat_sales) VALUES ($1, $2)
       ON CONFLICT (tenant_id) DO UPDATE SET repeat_sales = EXCLUDED.repeat_sales, updated_at = now()
       RETURNING repeat_sales`,
      [req.tenantId, body.repeat_sales],
      { tenantId: req.tenantId, userId: req.userId }
    );
    return { ...CRM_SETTING_DEFAULTS, ...r.rows[0] };
  }
}
