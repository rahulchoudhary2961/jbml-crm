import { Body, Controller, HttpCode, Param, Post, UseGuards, Request as NestRequest } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { DuplicateScanService } from './duplicate-scan.service.js';
import { MergeService } from './merge.service.js';

const ctx = (req: any) => ({ tenantId: req.tenantId as string, userId: req.userId as string });

/** Merging contacts, companies and deals, and the search for duplicates (CRM-01, CRM-22). `kind` is contact, company or deal. */
@Controller('merge')
@UseGuards(AuthGuard)
export class MergeController {
  constructor(private merges: MergeService, private duplicates: DuplicateScanService) {}

  @Post(':kind/preview')
  @HttpCode(200)
  preview(@NestRequest() req: any, @Param('kind') kind: string, @Body() body: any) {
    return this.merges.preview(ctx(req), kind, body ?? {});
  }

  @Post(':kind')
  @HttpCode(200)
  merge(@NestRequest() req: any, @Param('kind') kind: string, @Body() body: any) {
    return this.merges.merge(ctx(req), kind, body ?? {});
  }

  /** Groups of contacts or companies that look the same. A POST, because it may merge exact ones when the company switched that on. */
  @Post(':kind/duplicates')
  @HttpCode(200)
  scan(@NestRequest() req: any, @Param('kind') kind: string, @Body() body: any) {
    return this.duplicates.scan(ctx(req), kind, body ?? {});
  }

  @Post(':kind/not-duplicates')
  @HttpCode(200)
  notDuplicates(@NestRequest() req: any, @Param('kind') kind: string, @Body() body: any) {
    return this.duplicates.notDuplicates(ctx(req), kind, body ?? {});
  }
}
