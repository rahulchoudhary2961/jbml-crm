import { Body, Controller, Delete, Get, Param, Post, Put, Query, Request as NestRequest, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { WorkflowsService } from './workflows.service.js';

const ctx = (req: any) => ({ tenantId: req.tenantId as string, userId: req.userId as string });

/** Workflows (CRM-46): building, running and importing/exporting them, and deciding approvals. */
@Controller('workflows')
@UseGuards(AuthGuard)
export class WorkflowsController {
  constructor(private workflows: WorkflowsService) {}

  @Get('catalogue')
  catalogue(@NestRequest() req: any) {
    return this.workflows.catalogue(ctx(req));
  }

  @Get()
  list(@NestRequest() req: any, @Query('entity') entity?: string) {
    return this.workflows.list(ctx(req), entity);
  }

  @Post()
  create(@NestRequest() req: any, @Body() body: any) {
    return this.workflows.create(ctx(req), body ?? {});
  }

  @Get('runs')
  runs(@NestRequest() req: any, @Query('workflow_id') workflowId?: string) {
    return this.workflows.runs(ctx(req), workflowId);
  }

  @Get('approvals/mine')
  myApprovals(@NestRequest() req: any) {
    return this.workflows.myApprovals(ctx(req));
  }

  @Post('approvals/:id/decide')
  decide(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.workflows.decide(ctx(req), id, body?.approve === true, body?.comment);
  }

  @Get('record/:entity/:id')
  runsFor(@NestRequest() req: any, @Param('entity') entity: string, @Param('id') id: string) {
    return this.workflows.forRecord(ctx(req), entity, id);
  }

  @Get('runs/:id')
  run(@NestRequest() req: any, @Param('id') id: string) {
    return this.workflows.run(ctx(req), id);
  }

  @Get('runs/:id/rounds/:step')
  rounds(@NestRequest() req: any, @Param('id') id: string, @Param('step') step: string) {
    return this.workflows.rounds(ctx(req), id, step);
  }

  @Post('runs/:id/stop')
  stopRun(@NestRequest() req: any, @Param('id') id: string) {
    return this.workflows.stopRun(ctx(req), id);
  }

  @Post('runs/:id/press')
  press(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.workflows.press(ctx(req), id, body ?? {});
  }

  @Get(':id')
  get(@NestRequest() req: any, @Param('id') id: string) {
    return this.workflows.get(ctx(req), id);
  }

  @Put(':id')
  update(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.workflows.update(ctx(req), id, body ?? {});
  }

  @Delete(':id')
  remove(@NestRequest() req: any, @Param('id') id: string) {
    return this.workflows.remove(ctx(req), id);
  }

  @Get(':id/export')
  export(@NestRequest() req: any, @Param('id') id: string) {
    return this.workflows.export(ctx(req), id);
  }

  @Post('import')
  import(@NestRequest() req: any, @Body() body: any) {
    return this.workflows.import(ctx(req), body ?? {});
  }

  @Post(':id/start/:recordId')
  start(@NestRequest() req: any, @Param('id') id: string, @Param('recordId') recordId: string) {
    return this.workflows.start(ctx(req), id, recordId);
  }
}
