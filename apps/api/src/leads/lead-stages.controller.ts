import { Body, Controller, Get, Put, UseGuards, Request as NestRequest } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { requireRight } from '../common/access.js';
import { DatabaseService } from '../database/database.service.js';
import { LeadStagesService } from './lead-stages.service.js';

/** A company's lead stages (CRM-24). Reading is open to everyone in the company; only the owner and admins edit (finer roles: ADM-05). */
@Controller('lead-stages')
@UseGuards(AuthGuard)
export class LeadStagesController {
  constructor(private stages: LeadStagesService, private db: DatabaseService) {}

  @Get()
  async list(@NestRequest() req: any) {
    return this.stages.list(req.tenantId);
  }

  @Put()
  async save(@NestRequest() req: any, @Body() body: any) {
    await requireRight(this.db, req, 'stages', 'change lead stages');
    return this.stages.save({ tenantId: req.tenantId, userId: req.userId }, body);
  }
}
