import { Body, Controller, Delete, Get, Param, Post, Put, UseGuards, Request as NestRequest } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { DetailTemplatesService } from './detail-templates.service.js';

/** The legal details asked of each kind of client (CRM-08). */
@Controller('detail-templates')
@UseGuards(AuthGuard)
export class DetailTemplatesController {
  constructor(private templates: DetailTemplatesService) {}

  @Get()
  list(@NestRequest() req: any) {
    return this.templates.list({ tenantId: req.tenantId, userId: req.userId });
  }

  @Post()
  create(@NestRequest() req: any, @Body() body: any) {
    return this.templates.save({ tenantId: req.tenantId, userId: req.userId }, null, body);
  }

  @Put(':id')
  update(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.templates.save({ tenantId: req.tenantId, userId: req.userId }, id, body);
  }

  @Delete(':id')
  remove(@NestRequest() req: any, @Param('id') id: string) {
    return this.templates.remove({ tenantId: req.tenantId, userId: req.userId }, id);
  }
}
