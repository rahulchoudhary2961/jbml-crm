import { RecordTasksService } from '../tasks/record-tasks.service.js';
import { recordIds } from '../common/bulk.js';
import { Body, Controller, Delete, Get, Param, Post, Put, Query, UseGuards, Request as NestRequest } from '@nestjs/common';
import { DealsService } from './deals.service.js';
import { DealImportService } from './deal-import.service.js';
import { AuthGuard } from '../auth/auth.guard.js';
import { found } from '../common/db-helpers.js';
import { requireRight } from '../common/access.js';
import { DatabaseService } from '../database/database.service.js';

const ctx = (req: any) => ({ tenantId: req.tenantId as string, userId: req.userId as string });

/** Deals and pipelines (CRM-06, CRM-07). */
@Controller('deals')
@UseGuards(AuthGuard)
export class DealsController {
  constructor(private deals: DealsService, private db: DatabaseService, private recordTasks: RecordTasksService, private dealImport: DealImportService) {}

  /** Deals from a sheet (CRM-01, CRM-34). */
  @Post('import')
  async importRows(@NestRequest() req: any, @Body() body: any) {
    return this.dealImport.importRows(ctx(req), body ?? {});
  }

  /** One filtered, sorted page of deals with the chips' counts (CRM-34). */
  @Get()
  async list(@NestRequest() req: any, @Query() query: Record<string, string>) {
    const { skip, take, ...filters } = query;
    return this.deals.list(ctx(req), filters, { skip: skip ? parseInt(skip) || 0 : 0, take: take ? parseInt(take) || 25 : 25 });
  }

  /** The board: every stage's first deals and total in one request. */
  @Get('board')
  async board(@NestRequest() req: any, @Query() query: Record<string, string>) {
    const { take, ...filters } = query;
    return this.deals.board(ctx(req), filters, take ? parseInt(take) || 25 : 25);
  }

  /** All six columns of the Activities view in one request (CRM-33). */
  @Get('columns')
  async columns(@NestRequest() req: any, @Query() query: Record<string, string>) {
    const { take, ...filters } = query;
    return this.deals.columns(ctx(req), filters, take ? parseInt(take) || 25 : 25);
  }

  /** Deals on a month calendar by a date field (CRM-33). */
  @Get('calendar')
  async calendar(@NestRequest() req: any, @Query() query: Record<string, string>) {
    return this.deals.calendar(ctx(req), query);
  }

  @Get('pipelines')
  async getPipelines(@NestRequest() req: any) {
    return this.deals.getPipelines(req.tenantId);
  }

  @Post('pipelines')
  async createPipeline(@NestRequest() req: any, @Body() body: any) {
    await requireRight(this.db, ctx(req), 'pipelines', 'add pipelines');
    return this.deals.createPipeline(ctx(req), body);
  }

  @Get('pipelines/:pipelineId')
  async getPipeline(@NestRequest() req: any, @Param('pipelineId') pipelineId: string) {
    return found(await this.deals.getPipelineWithStages(req.tenantId, pipelineId), 'Pipeline');
  }

  /** A copy of a pipeline with its stages, permissions and layout (CRM-36). */
  @Post('pipelines/:pipelineId/copy')
  async copyPipeline(@NestRequest() req: any, @Param('pipelineId') pipelineId: string, @Body() body: any) {
    await requireRight(this.db, ctx(req), 'pipelines', 'add pipelines');
    return this.deals.copyPipeline(ctx(req), pipelineId, body ?? {});
  }

  /** The order the pipelines are listed in (CRM-36). */
  @Put('pipelines/order')
  async orderPipelines(@NestRequest() req: any, @Body() body: any) {
    await requireRight(this.db, ctx(req), 'pipelines', 'change pipelines');
    return this.deals.orderPipelines(ctx(req), body?.ids);
  }

  @Put('pipelines/:pipelineId')
  async updatePipeline(@NestRequest() req: any, @Param('pipelineId') pipelineId: string, @Body() body: any) {
    await requireRight(this.db, ctx(req), 'pipelines', 'change pipelines');
    return this.deals.updatePipeline(ctx(req), pipelineId, body);
  }

  @Delete('pipelines/:pipelineId')
  async deletePipeline(@NestRequest() req: any, @Param('pipelineId') pipelineId: string) {
    await requireRight(this.db, ctx(req), 'pipelines', 'delete pipelines');
    return this.deals.deletePipeline(ctx(req), pipelineId);
  }

  @Put('pipelines/:pipelineId/stages')
  async saveStages(@NestRequest() req: any, @Param('pipelineId') pipelineId: string, @Body() body: any) {
    await requireRight(this.db, ctx(req), 'stages', 'change pipeline stages');
    return this.deals.saveStages(ctx(req), pipelineId, body);
  }

  /** What a deal made from this quote starts with (CRM-06, CRM-09). */
  @Get('from-quote/:quoteId')
  async quoteStart(@NestRequest() req: any, @Param('quoteId') quoteId: string) {
    return this.deals.quoteStart(ctx(req), quoteId);
  }

  @Get('pipeline/:pipelineId')
  async getDealsByPipeline(@NestRequest() req: any, @Param('pipelineId') pipelineId: string, @Query('status') status?: string, @Query('repeat') repeat?: string) {
    return this.deals.getDealsByPipeline(req.tenantId, pipelineId, ['open', 'won', 'lost', 'all'].includes(status ?? '') ? status : 'open', repeat);
  }

  /** One task per selected deal (CRM-34), linked to it. */
  @Post('bulk-task')
  async bulkTask(@NestRequest() req: any, @Body() body: any) {
    const ctx = { tenantId: req.tenantId, userId: req.userId };
    return this.recordTasks.create(ctx, 'deal', await recordIds(body ?? {}, (f) => this.deals.idsMatching(ctx, f)), body ?? {});
  }

  @Post('bulk')
  async bulk(@NestRequest() req: any, @Body() body: any) {
    return this.deals.bulk(ctx(req), body ?? {});
  }

  @Post()
  async create(@NestRequest() req: any, @Body() body: any) {
    return this.deals.createDeal(ctx(req), body);
  }

  @Get(':id')
  async get(@NestRequest() req: any, @Param('id') id: string) {
    return found(await this.deals.getDeal(req.tenantId, id), 'Deal');
  }

  @Get(':id/timeline')
  async timeline(@NestRequest() req: any, @Param('id') id: string) {
    return this.deals.getTimeline(req.tenantId, id);
  }

  @Post(':id/activities')
  async addActivity(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.deals.addActivity(ctx(req), id, body);
  }

  @Put(':id')
  async update(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.deals.updateDeal(ctx(req), id, body);
  }

  @Delete(':id')
  async delete(@NestRequest() req: any, @Param('id') id: string) {
    found((await this.deals.deleteDeal(req.tenantId, id, req.userId)) || null, 'Deal');
    return { deleted: true };
  }
}
