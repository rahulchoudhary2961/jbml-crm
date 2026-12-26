import { Body, Controller, Delete, Get, Param, Post, Put, Query, UseGuards, Request as NestRequest } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { FunnelsService } from './funnels.service.js';
import { ReportsService } from './reports.service.js';
import { SalesPlanService } from './sales-plan.service.js';
import { SchedulesService } from './schedules.service.js';

/** Funnels, reports per person, the sales plan and scheduled report emails (CRM-43). All run as the signed-in person. */
@Controller('reports')
@UseGuards(AuthGuard)
export class ReportsController {
  constructor(
    private funnels: FunnelsService,
    private reports: ReportsService,
    private schedules: SchedulesService,
    private plan: SalesPlanService
  ) {}

  private who = (req: any) => ({ tenantId: req.tenantId as string, userId: req.userId as string });

  @Get('funnel')
  funnel(@NestRequest() req: any, @Query() q: any) {
    return this.funnels.funnel(this.who(req), q);
  }

  @Get('people')
  people(@NestRequest() req: any, @Query() q: any) {
    return this.reports.people(this.who(req), q);
  }

  @Get('sales-plan')
  salesPlan(@NestRequest() req: any, @Query() q: any) {
    return this.reports.salesPlan(this.who(req), q);
  }

  @Put('sales-plan')
  saveTargets(@NestRequest() req: any, @Body() body: any) {
    return this.reports.saveTargets(this.who(req), body);
  }

  /** The plan by month, quarter, half-year or year, per person, per pipeline or for the company. */
  @Get('plan')
  getPlan(@NestRequest() req: any, @Query() q: any) {
    return this.plan.get(this.who(req), q);
  }

  @Put('plan')
  setPlan(@NestRequest() req: any, @Body() body: any) {
    return this.plan.set(this.who(req), body);
  }

  @Get('schedules')
  listSchedules(@NestRequest() req: any) {
    return this.schedules.list(this.who(req));
  }

  @Post('schedules')
  createSchedule(@NestRequest() req: any, @Body() body: any) {
    return this.schedules.create(this.who(req), body);
  }

  @Put('schedules/:id')
  updateSchedule(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.schedules.update(this.who(req), id, body);
  }

  @Delete('schedules/:id')
  removeSchedule(@NestRequest() req: any, @Param('id') id: string) {
    return this.schedules.remove(this.who(req), id);
  }

  @Post('schedules/:id/send-now')
  sendNow(@NestRequest() req: any, @Param('id') id: string) {
    return this.schedules.sendNow(this.who(req), id);
  }

  @Get('outbox')
  outbox(@NestRequest() req: any) {
    return this.schedules.outbox(this.who(req));
  }

  @Get('outbox/:id')
  outboxMessage(@NestRequest() req: any, @Param('id') id: string) {
    return this.schedules.outboxMessage(this.who(req), id);
  }
}
