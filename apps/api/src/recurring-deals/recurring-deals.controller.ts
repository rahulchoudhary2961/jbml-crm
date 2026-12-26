import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, UseGuards, Request as NestRequest } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { RecurringDealsService } from './recurring-deals.service.js';

const ctx = (req: any) => ({ tenantId: req.tenantId as string, userId: req.userId as string });

/** Recurring deals (CRM-37): a deal that makes a copy of itself on a schedule. */
@Controller('recurring-deals')
@UseGuards(AuthGuard)
export class RecurringDealsController {
  constructor(private recurring: RecurringDealsService) {}

  @Get()
  list(@NestRequest() req: any) {
    return this.recurring.list(ctx(req));
  }

  @Get('for-deal/:dealId')
  forDeal(@NestRequest() req: any, @Param('dealId', ParseUUIDPipe) dealId: string) {
    return this.recurring.forDeal(ctx(req), dealId);
  }

  @Post()
  create(@NestRequest() req: any, @Body() body: any) {
    return this.recurring.create(ctx(req), body ?? {});
  }

  @Get(':id')
  get(@NestRequest() req: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.recurring.get(ctx(req), id);
  }

  @Patch(':id')
  update(@NestRequest() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: any) {
    return this.recurring.update(ctx(req), id, body ?? {});
  }

  /** One deal from the schedule now, whatever its next date. */
  @Post(':id/deal')
  createNow(@NestRequest() req: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.recurring.createNow(ctx(req), id);
  }

  @Post(':id/pause')
  pause(@NestRequest() req: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.recurring.setPaused(ctx(req), id, true);
  }

  @Post(':id/resume')
  resume(@NestRequest() req: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.recurring.setPaused(ctx(req), id, false);
  }

  /** Take the products, amount and currency from the schedule's deal again. */
  @Post(':id/refresh')
  refresh(@NestRequest() req: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.recurring.refresh(ctx(req), id);
  }

  @Delete(':id')
  remove(@NestRequest() req: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.recurring.remove(ctx(req), id);
  }
}
