import { Body, Controller, Get, Param, Post, Put, Query, Request as NestRequest, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { AutomationService } from './automation.service.js';

const ctx = (req: any) => ({ tenantId: req.tenantId as string, userId: req.userId as string });

/** Automation rules and triggers (CRM-44, CRM-45, CRM-36). */
@Controller('automation')
@UseGuards(AuthGuard)
export class AutomationController {
  constructor(private automation: AutomationService) {}

  @Get('catalogue')
  catalogue(@NestRequest() req: any) {
    return this.automation.catalogue(ctx(req));
  }

  @Get('board')
  board(@NestRequest() req: any, @Query('entity') entity: string, @Query('pipeline_id') pipelineId?: string) {
    return this.automation.board(ctx(req), entity, pipelineId);
  }

  @Put('board')
  save(@NestRequest() req: any, @Body() body: any) {
    return this.automation.save(ctx(req), body ?? {});
  }

  @Post('transfer')
  transfer(@NestRequest() req: any, @Body() body: any) {
    return this.automation.transfer(ctx(req), body ?? {});
  }

  @Post('transfer/undo')
  undo(@NestRequest() req: any, @Body() body: any) {
    return this.automation.undoTransfer(ctx(req), body ?? {});
  }

  @Get('record/:entity/:id')
  record(@NestRequest() req: any, @Param('entity') entity: string, @Param('id') id: string) {
    return this.automation.forRecord(ctx(req), entity, id);
  }

  @Post('record/:entity/:id/stop')
  stop(@NestRequest() req: any, @Param('entity') entity: string, @Param('id') id: string) {
    return this.automation.stop(ctx(req), entity, id);
  }

  @Get('work-schedule')
  workSchedule(@NestRequest() req: any) {
    return this.automation.workSchedule(ctx(req));
  }

  @Put('work-schedule')
  saveWorkSchedule(@NestRequest() req: any, @Body() body: any) {
    return this.automation.saveWorkSchedule(ctx(req), body ?? {});
  }

  @Post('test')
  test(@NestRequest() req: any, @Body() body: any) {
    return this.automation.test(ctx(req), body ?? {});
  }
}
