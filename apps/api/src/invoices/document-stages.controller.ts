import { Body, Controller, Get, Put, Query, UseGuards, Request as NestRequest } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { requireRight } from '../common/access.js';
import { DatabaseService } from '../database/database.service.js';
import { DocumentStagesService, cleanKind } from './document-stages.service.js';

/** A company's quote stages and invoice stages (CRM-39). Everyone in the company reads them; the "stages" right edits them. */
@Controller('document-stages')
@UseGuards(AuthGuard)
export class DocumentStagesController {
  constructor(private stages: DocumentStagesService, private db: DatabaseService) {}

  @Get()
  async list(@NestRequest() req: any, @Query('kind') kind?: string) {
    return this.stages.list(req.tenantId, cleanKind(kind));
  }

  @Put()
  async save(@NestRequest() req: any, @Body() body: any) {
    await requireRight(this.db, req, 'stages', 'change quote and invoice stages');
    return this.stages.save({ tenantId: req.tenantId, userId: req.userId }, body ?? {});
  }
}
