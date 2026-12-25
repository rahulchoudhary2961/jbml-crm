import { Body, Controller, Get, Param, Post, Query, UseGuards, Request as NestRequest } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { ChangeHistoryService } from './change-history.service.js';
import { HistoryService } from './history.service.js';

const ctx = (req: any) => ({ tenantId: req.tenantId as string, userId: req.userId as string });

/** Timelines of contacts, companies, quotes and invoices (CRM-34). */
@Controller('history')
@UseGuards(AuthGuard)
export class HistoryController {
  constructor(private history: HistoryService, private changes: ChangeHistoryService) {}

  /** Every change to every kind of record, for people with the right to see it (ADM-05). */
  @Get()
  async all(@NestRequest() req: any, @Query('person') person?: string, @Query('kind') kind?: string, @Query('from') from?: string, @Query('to') to?: string, @Query('cursor') cursor?: string) {
    return this.changes.list(ctx(req), { person, kind, from, to, cursor });
  }

  @Get(':type/:id')
  async list(@NestRequest() req: any, @Param('type') type: string, @Param('id') id: string, @Query('cursor') cursor?: string) {
    return this.history.list(ctx(req), type, id, cursor);
  }

  @Post(':type/:id')
  async add(@NestRequest() req: any, @Param('type') type: string, @Param('id') id: string, @Body() body: any) {
    return this.history.add(ctx(req), type, id, body ?? {});
  }
}
