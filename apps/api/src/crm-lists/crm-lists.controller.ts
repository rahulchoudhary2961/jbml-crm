import { Body, Controller, Get, Param, Put, UseGuards, Request as NestRequest } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { requireRight } from '../common/access.js';
import { DatabaseService } from '../database/database.service.js';
import { CrmListsService } from './crm-lists.service.js';

/** Dropdown lists (CRM-27). Everyone in the company reads them; the owner and admins edit. */
@Controller('crm-lists')
@UseGuards(AuthGuard)
export class CrmListsController {
  constructor(private lists: CrmListsService, private db: DatabaseService) {}

  @Get()
  async list(@NestRequest() req: any) {
    return this.lists.list(req.tenantId);
  }

  @Put(':list')
  async save(@NestRequest() req: any, @Param('list') list: string, @Body() body: any) {
    await requireRight(this.db, req, 'crm_settings', 'change the dropdown lists');
    return this.lists.save({ tenantId: req.tenantId, userId: req.userId }, list, body);
  }
}
