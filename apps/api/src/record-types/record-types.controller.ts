import { Body, Controller, Delete, Get, Param, Post, Put, Query, UseGuards, Request as NestRequest } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { requireAdmin } from '../common/admin.js';
import { hasRight, requireRight } from '../common/access.js';
import { DatabaseService } from '../database/database.service.js';
import { ItemsService } from './items.service.js';
import { RecordTypesService } from './record-types.service.js';

const ctx = (req: any) => ({ tenantId: req.tenantId as string, userId: req.userId as string });

/**
 * Custom record types (CRM-47). Everyone reads the types they may read; the CRM settings right creates and changes them; the owner and
 * admins set each role's levels on a type, as on the Roles page.
 */
@Controller('record-types')
@UseGuards(AuthGuard)
export class RecordTypesController {
  constructor(
    private types: RecordTypesService,
    private items: ItemsService,
    private db: DatabaseService
  ) {}

  private settings = (req: any) => requireRight(this.db, req, 'crm_settings', 'change record types');

  @Get()
  async list(@NestRequest() req: any, @Query('manage') manage?: string) {
    if (manage === '1') await this.settings(req);
    return { types: await this.types.list(ctx(req), manage === '1'), can_manage: await hasRight(this.db, req, 'crm_settings') };
  }

  @Post()
  async create(@NestRequest() req: any, @Body() body: any) {
    await this.settings(req);
    return this.types.create(ctx(req), body ?? {});
  }

  @Get(':id')
  async get(@NestRequest() req: any, @Param('id') id: string, @Query('manage') manage?: string) {
    if (manage === '1') await this.settings(req);
    return this.types.get(ctx(req), id, manage === '1');
  }

  @Put(':id')
  async update(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    await this.settings(req);
    return this.types.update(ctx(req), id, body ?? {});
  }

  @Get(':id/usage')
  async usage(@NestRequest() req: any, @Param('id') id: string) {
    await this.settings(req);
    return this.types.usage(ctx(req), id);
  }

  @Delete(':id')
  async remove(@NestRequest() req: any, @Param('id') id: string) {
    await this.settings(req);
    return this.types.remove(ctx(req), id);
  }

  @Put(':id/stages')
  async stages(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    await this.settings(req);
    return this.types.saveStages(ctx(req), id, body ?? {});
  }

  @Get(':id/permissions')
  async permissions(@NestRequest() req: any, @Param('id') id: string) {
    await requireAdmin(this.db, req, 'manage roles and permissions');
    return this.types.permissions(ctx(req), id);
  }

  @Put(':id/permissions')
  async savePermissions(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    await requireAdmin(this.db, req, 'manage roles and permissions');
    return this.types.savePermissions(ctx(req), id, body ?? {});
  }

  @Get(':id/items')
  list_(@NestRequest() req: any, @Param('id') id: string, @Query() query: Record<string, string>) {
    return this.items.list(ctx(req), id, query);
  }

  @Get(':id/board')
  board(@NestRequest() req: any, @Param('id') id: string, @Query() query: Record<string, string>) {
    const { take, ...rest } = query;
    return this.items.board(ctx(req), id, rest, Number(take ?? 25));
  }

  @Post(':id/items')
  create_(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.items.create(ctx(req), id, body ?? {});
  }

  @Post(':id/items/bulk')
  bulk(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.items.bulk(ctx(req), id, body ?? {});
  }

  @Post(':id/import')
  importRows(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.items.importRows(ctx(req), id, body ?? {});
  }

  @Get(':id/export')
  exportFile(@NestRequest() req: any, @Param('id') id: string, @Query() query: Record<string, string>) {
    return this.items.exportFile(ctx(req), id, query);
  }
}

/** One item of a record type (CRM-47): read, change, move, hand over, delete, and its links. */
@Controller('items')
@UseGuards(AuthGuard)
export class ItemsController {
  constructor(private items: ItemsService) {}

  /** The items linked to a deal, contact, company or item, by type (the deal page's tab). */
  @Get('linked/:kind/:id')
  linked(@NestRequest() req: any, @Param('kind') kind: string, @Param('id') id: string) {
    return this.items.linkedTo(ctx(req), kind, id);
  }

  @Get(':id')
  get(@NestRequest() req: any, @Param('id') id: string) {
    return this.items.get(ctx(req), id);
  }

  @Put(':id')
  update(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.items.update(ctx(req), id, body ?? {});
  }

  @Post(':id/stage')
  stage(@NestRequest() req: any, @Param('id') id: string, @Body() body: { stage_id?: string }) {
    return this.items.changeStage(ctx(req), id, String(body?.stage_id ?? ''));
  }

  @Post(':id/owner')
  owner(@NestRequest() req: any, @Param('id') id: string, @Body() body: { owner_id?: string | null }) {
    return this.items.changeOwner(ctx(req), id, body?.owner_id ?? null);
  }

  @Delete(':id')
  remove(@NestRequest() req: any, @Param('id') id: string) {
    return this.items.remove(ctx(req), id);
  }

  @Get(':id/links')
  links(@NestRequest() req: any, @Param('id') id: string) {
    return this.items.listLinks(ctx(req), id);
  }

  @Post(':id/links')
  addLink(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.items.addLink(ctx(req), id, body ?? {});
  }

  @Delete(':id/links/:linkId')
  removeLink(@NestRequest() req: any, @Param('id') id: string, @Param('linkId') linkId: string) {
    return this.items.removeLink(ctx(req), id, linkId);
  }
}
