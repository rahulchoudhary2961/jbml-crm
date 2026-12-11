import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  UseGuards,
  Request as NestRequest,
} from '@nestjs/common';
import { DealsService } from './deals.service.js';
import { AuthGuard } from '../auth/auth.guard.js';
import { found } from '../common/db-helpers.js';

@Controller('deals')
@UseGuards(AuthGuard)
export class DealsController {
  constructor(private deals: DealsService) {}

  @Get('pipelines')
  async getPipelines(@NestRequest() req: any) {
    return this.deals.getPipelines(req.tenantId);
  }

  @Get('pipelines/:pipelineId')
  async getPipeline(
    @NestRequest() req: any,
    @Param('pipelineId') pipelineId: string
  ) {
    return found(await this.deals.getPipelineWithStages(req.tenantId, pipelineId), 'Pipeline');
  }

  @Get('pipeline/:pipelineId')
  async getDealsByPipeline(
    @NestRequest() req: any,
    @Param('pipelineId') pipelineId: string
  ) {
    return this.deals.getDealsByPipeline(req.tenantId, pipelineId);
  }

  @Post()
  async create(
    @NestRequest() req: any,
    @Body()
    body: {
      name: string;
      pipeline_id: string;
      stage_id?: string;
      value?: number;
      win_probability?: number;
      owner_id?: string;
      expected_close_date?: string;
    }
  ) {
    return this.deals.createDeal(req.tenantId, body);
  }

  @Get(':id')
  async get(@NestRequest() req: any, @Param('id') id: string) {
    return found(await this.deals.getDeal(req.tenantId, id), 'Deal');
  }

  @Put(':id')
  async update(
    @NestRequest() req: any,
    @Param('id') id: string,
    @Body() body: any
  ) {
    return found(await this.deals.updateDeal(req.tenantId, id, body), 'Deal');
  }

  @Delete(':id')
  async delete(@NestRequest() req: any, @Param('id') id: string) {
    found((await this.deals.deleteDeal(req.tenantId, id)) || null, 'Deal');
    return { deleted: true };
  }
}
