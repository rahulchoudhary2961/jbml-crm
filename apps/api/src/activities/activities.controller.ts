import { Body, Controller, Delete, Get, Param, Post, Put, Query, UseGuards, Request as NestRequest } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { ActivitiesService } from './activities.service.js';

const ctx = (req: any) => ({ tenantId: req.tenantId as string, userId: req.userId as string });

/** Activities on leads, deals, contacts, companies and quotes or invoices (CRM-31). */
@Controller('crm-activities')
@UseGuards(AuthGuard)
export class ActivitiesController {
  constructor(private activities: ActivitiesService) {}

  @Get()
  async list(@NestRequest() req: any, @Query('type') type?: string, @Query('id') id?: string) {
    return this.activities.list(ctx(req), type, id);
  }

  @Post()
  async create(@NestRequest() req: any, @Body() body: any) {
    return this.activities.create(ctx(req), body ?? {});
  }

  /** Dragging a card in the Activities view (CRM-33). */
  @Post('move')
  async move(@NestRequest() req: any, @Body() body: any) {
    return this.activities.moveToBucket(ctx(req), body ?? {});
  }

  @Put(':id')
  async update(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.activities.update(ctx(req), id, body ?? {});
  }

  @Post(':id/complete')
  async complete(@NestRequest() req: any, @Param('id') id: string) {
    return this.activities.complete(ctx(req), id);
  }

  @Post(':id/postpone')
  async postpone(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.activities.postpone(ctx(req), id, body ?? {});
  }

  @Delete(':id')
  async remove(@NestRequest() req: any, @Param('id') id: string) {
    return this.activities.remove(ctx(req), id);
  }
}
