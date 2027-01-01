import { Body, Controller, Delete, Get, Param, Post, Put, Query, UseGuards, Request as NestRequest } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { GuestAllowed } from '../auth/guest-allowed.js';
import { requireRight, type Right } from '../common/access.js';
import { DatabaseService } from '../database/database.service.js';
import { CustomFieldsService } from './custom-fields.service.js';

/** Custom fields (ADM-13). Everyone reads the fields they may see; only the owner and admins define them. */
@Controller('custom-fields')
@UseGuards(AuthGuard)
export class CustomFieldsController {
  constructor(private fields: CustomFieldsService, private db: DatabaseService) {}

  private ctx = (req: any) => ({ tenantId: req.tenantId as string, userId: req.userId as string });
  private admin = (req: any, what: string, right: Right = 'fields') => requireRight(this.db, req, right, what);

  /** To a guest of a project the database gives only the fields of tasks. */
  @Get()
  @GuestAllowed()
  async list(@NestRequest() req: any, @Query('entity') entity?: string, @Query('manage') manage?: string) {
    if (manage === '1') await this.admin(req, 'manage custom fields');
    return this.fields.list(this.ctx(req), entity, manage === '1');
  }

  @Post()
  async create(@NestRequest() req: any, @Body() body: any) {
    await this.admin(req, 'add custom fields');
    return this.fields.create(this.ctx(req), body);
  }

  @Put('order')
  async reorder(@NestRequest() req: any, @Body() body: { entity?: string; ids?: unknown }) {
    await this.admin(req, 'reorder custom fields');
    return this.fields.reorder(this.ctx(req), String(body?.entity ?? ''), body?.ids);
  }

  @Get('record-search')
  async recordSearch(@NestRequest() req: any, @Query('target') target: string, @Query('q') q?: string) {
    return this.fields.recordSearch(req.tenantId, target, q);
  }

  @Get('record-names')
  async recordNames(@NestRequest() req: any, @Query('target') target: string, @Query('ids') ids?: string) {
    return this.fields.recordNames(req.tenantId, target, ids);
  }

  /** What a record's custom fields give a new record of another kind, and the names of those it has no field for (ADM-13). */
  @Get('carry')
  async carry(@NestRequest() req: any, @Query('from') from: string, @Query('id') id: string, @Query('to') to: string) {
    return this.fields.carry(this.ctx(req), from, id, to);
  }

  /** The same, after making the fields the other kind lacks. */
  @Post('carry')
  async carryAll(@NestRequest() req: any, @Body() body: any) {
    await this.admin(req, 'add custom fields');
    return this.fields.carry(this.ctx(req), body?.from, body?.id, body?.to, true);
  }

  @Get(':id/usage')
  async usage(@NestRequest() req: any, @Param('id') id: string) {
    await this.admin(req, 'manage custom fields');
    return this.fields.usage(req.tenantId, id);
  }

  @Put(':id')
  async update(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    await this.admin(req, 'change custom fields');
    return this.fields.update(this.ctx(req), id, body);
  }

  @Delete(':id')
  async remove(@NestRequest() req: any, @Param('id') id: string) {
    await this.admin(req, 'delete custom fields', 'delete_fields');
    return this.fields.remove(this.ctx(req), id);
  }
}
