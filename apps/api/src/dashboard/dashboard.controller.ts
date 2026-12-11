import {
  Controller,
  Get,
  Query,
  UseGuards,
  Request as NestRequest,
} from '@nestjs/common';
import { DashboardService } from './dashboard.service.js';
import { AuthGuard } from '../auth/auth.guard.js';

@Controller('dashboard')
@UseGuards(AuthGuard)
export class DashboardController {
  constructor(private dashboard: DashboardService) {}

  @Get()
  async getFullDashboard(
    @NestRequest() req: any,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('pipeline_id') pipelineId?: string,
    @Query('owner_id') ownerId?: string
  ) {
    return this.dashboard.getFullDashboard(req.tenantId, { from, to, pipeline_id: pipelineId, owner_id: ownerId });
  }

  @Get('leads')
  async getLeadsMetrics(@NestRequest() req: any) {
    return this.dashboard.getLeadsMetrics(req.tenantId);
  }

  @Get('deals')
  async getDealsMetrics(@NestRequest() req: any) {
    return this.dashboard.getDealsMetrics(req.tenantId);
  }

  @Get('contacts')
  async getContactsMetrics(@NestRequest() req: any) {
    return this.dashboard.getContactsMetrics(req.tenantId);
  }

  @Get('revenue')
  async getRevenueMetrics(@NestRequest() req: any) {
    return this.dashboard.getRevenueMetrics(req.tenantId);
  }

  @Get('funnel')
  async getConversionFunnel(@NestRequest() req: any) {
    return this.dashboard.getConversionFunnel(req.tenantId);
  }
}
