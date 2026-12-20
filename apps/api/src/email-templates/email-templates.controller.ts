import { Body, Controller, Delete, Get, Param, Post, Put, Query, UseGuards, Request as NestRequest } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { EmailTemplatesService } from './email-templates.service.js';

const ctx = (req: any) => ({ tenantId: req.tenantId as string, userId: req.userId as string });

/** Email templates with merge fields (CRM-41). */
@Controller('email-templates')
@UseGuards(AuthGuard)
export class EmailTemplatesController {
  constructor(private templates: EmailTemplatesService) {}

  @Get()
  async list(@NestRequest() req: any, @Query('record_type') type?: string, @Query('record_id') recordId?: string) {
    return this.templates.list(ctx(req), type, recordId);
  }

  @Get('fields')
  async fields(@NestRequest() req: any, @Query('record_type') type?: string) {
    return this.templates.fieldList(ctx(req), type);
  }

  /** Records to try a template on, as the person asking can see them. */
  @Get('records')
  async records(@NestRequest() req: any, @Query('record_type') type?: string, @Query('q') q?: string) {
    return this.templates.recordSearch(ctx(req), type, q);
  }

  /** Fills a draft that is not saved yet, from a record, for the preview while editing. */
  @Post('preview')
  async preview(@NestRequest() req: any, @Body() body: any) {
    return this.templates.preview(ctx(req), body ?? {}, body?.target_type, body?.record_id);
  }

  @Post()
  async create(@NestRequest() req: any, @Body() body: any) {
    return this.templates.create(ctx(req), body ?? {});
  }

  @Put(':id')
  async update(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.templates.update(ctx(req), id, body ?? {});
  }

  @Delete(':id')
  async remove(@NestRequest() req: any, @Param('id') id: string) {
    return this.templates.remove(ctx(req), id);
  }

  /** Fills a saved template from a record: { record_type, record_id }. */
  @Post(':id/render')
  async render(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.templates.render(ctx(req), id, body?.record_type, body?.record_id);
  }
}
