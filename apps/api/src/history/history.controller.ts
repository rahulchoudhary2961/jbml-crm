import { Body, Controller, Get, Param, Post, Query, UseGuards, Request as NestRequest } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { HistoryService } from './history.service.js';

const ctx = (req: any) => ({ tenantId: req.tenantId as string, userId: req.userId as string });

/** Timelines of contacts, companies, quotes and invoices (CRM-34). */
@Controller('history')
@UseGuards(AuthGuard)
export class HistoryController {
  constructor(private history: HistoryService) {}

  @Get(':type/:id')
  async list(@NestRequest() req: any, @Param('type') type: string, @Param('id') id: string, @Query('cursor') cursor?: string) {
    return this.history.list(ctx(req), type, id, cursor);
  }

  @Post(':type/:id')
  async add(@NestRequest() req: any, @Param('type') type: string, @Param('id') id: string, @Body() body: any) {
    return this.history.add(ctx(req), type, id, body ?? {});
  }
}
