import { Controller, Get, Param, Query, UseGuards, Request as NestRequest } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { ExportsService } from './exports.service.js';

/** The file behind each list's Export button (CRM-34), Excel or CSV: the list's own filters, the export right, the person's reach. */
@Controller('exports')
@UseGuards(AuthGuard)
export class ExportsController {
  constructor(private exports: ExportsService) {}

  @Get(':kind')
  async file(@NestRequest() req: any, @Param('kind') kind: string, @Query() query: Record<string, string>) {
    return this.exports.file({ tenantId: req.tenantId, userId: req.userId }, kind, query);
  }
}
