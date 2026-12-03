import {
  Controller,
  Get,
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
  async getFullDashboard(@NestRequest() req: any) {
    return this.dashboard.getFullDashboard(req.tenantId);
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
