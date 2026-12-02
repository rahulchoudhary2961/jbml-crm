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
    return this.deals.getPipelineWithStages(req.tenantId, pipelineId);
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
    return this.deals.getDeal(req.tenantId, id);
  }

  @Put(':id')
  async update(
    @NestRequest() req: any,
    @Param('id') id: string,
    @Body() body: any
  ) {
    return this.deals.updateDeal(req.tenantId, id, body);
  }

  @Delete(':id')
  async delete(@NestRequest() req: any, @Param('id') id: string) {
    const deleted = await this.deals.deleteDeal(req.tenantId, id);
    return { deleted };
  }
}
