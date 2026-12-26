import { Body, Controller, Delete, Get, Param, Post, Put, Query, Request as NestRequest, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { AutomationService } from './automation.service.js';
import { AutomationTestLogsService } from './test-logs.service.js';
import { TunnelsService } from './tunnels.service.js';
import { AutomationValuesService } from './values.service.js';

const ctx = (req: any) => ({ tenantId: req.tenantId as string, userId: req.userId as string });

/** Automation rules and triggers (CRM-44, CRM-45, CRM-36). */
@Controller('automation')
@UseGuards(AuthGuard)
export class AutomationController {
  constructor(private automation: AutomationService, private values: AutomationValuesService, private logs: AutomationTestLogsService, private tunnels: TunnelsService) {}

  /** Pipelines and the tunnels between them (CRM-36). */
  @Get('tunnels')
  listTunnels(@NestRequest() req: any) {
    return this.tunnels.list(ctx(req));
  }

  @Post('tunnels')
  addTunnel(@NestRequest() req: any, @Body() body: any) {
    return this.tunnels.create(ctx(req), body ?? {});
  }

  @Put('tunnels/:id')
  changeTunnel(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.tunnels.update(ctx(req), id, body ?? {});
  }

  @Delete('tunnels/:id')
  removeTunnel(@NestRequest() req: any, @Param('id') id: string) {
    return this.tunnels.remove(ctx(req), id);
  }

  @Get('test-logs')
  listLogs(@NestRequest() req: any) {
    return this.logs.list(ctx(req));
  }

  @Get('test-logs/:id')
  log(@NestRequest() req: any, @Param('id') id: string) {
    return this.logs.get(ctx(req), id);
  }

  @Put('test-logs/:id')
  renameLog(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.logs.rename(ctx(req), id, body?.name);
  }

  @Delete('test-logs/:id')
  removeLog(@NestRequest() req: any, @Param('id') id: string) {
    return this.logs.remove(ctx(req), id);
  }

  /** "Restart automation rules" on chosen records: { entity, record_type_id?, ids } or { …, filter }. */
  @Post('restart')
  restart(@NestRequest() req: any, @Body() body: any) {
    return this.automation.restart(ctx(req), body ?? {});
  }

  /** The records a filter matches, fixed before a long restart starts: the page then sends them in batches and can stop (CRM-25). */
  @Post('restart/ids')
  async restartIds(@NestRequest() req: any, @Body() body: any) {
    const ids = await this.automation.restartIds(ctx(req), body ?? {});
    return { ids, total: ids.length };
  }

  @Get('values')
  listValues(@NestRequest() req: any) {
    return this.values.list(ctx(req));
  }

  @Post('values')
  addValue(@NestRequest() req: any, @Body() body: any) {
    return this.values.create(ctx(req), body ?? {});
  }

  @Put('values/:id')
  changeValue(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.values.update(ctx(req), id, body ?? {});
  }

  @Delete('values/:id')
  removeValue(@NestRequest() req: any, @Param('id') id: string) {
    return this.values.remove(ctx(req), id);
  }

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
