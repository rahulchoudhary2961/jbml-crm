import { Body, Controller, Get, Post, Put, Query, UseGuards, Request as NestRequest } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { ActivityLogService } from './activity-log.service.js';

const ctx = (req: any) => ({ tenantId: req.tenantId as string, userId: req.userId as string });

/** The activity log (ADM-10), for the owner and admins. There is deliberately no way to change or remove an entry. */
@Controller('activity-log')
@UseGuards(AuthGuard)
export class ActivityLogController {
  constructor(private activity: ActivityLogService) {}

  @Get()
  async list(@NestRequest() req: any, @Query() query: Record<string, string>) {
    return this.activity.list(ctx(req), query);
  }

  @Get('export')
  async export(@NestRequest() req: any, @Query() query: Record<string, string>) {
    return this.activity.export(ctx(req), query);
  }

  @Put('settings')
  async settings(@NestRequest() req: any, @Body() body: any) {
    return this.activity.saveSettings(ctx(req), body);
  }

  @Post('browser-export')
  async browserExport(@NestRequest() req: any, @Body() body: any) {
    return this.activity.browserExport(ctx(req), body?.what);
  }
}
