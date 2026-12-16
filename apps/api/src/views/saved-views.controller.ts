import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query, UseGuards, Request as NestRequest } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { SavedViewsService, cleanEntity } from './saved-views.service.js';

const ctx = (req: any) => ({ tenantId: req.tenantId as string, userId: req.userId as string });

/** Saved views for the lead and deal lists (CRM-03), private to each person. */
@Controller('views')
@UseGuards(AuthGuard)
export class SavedViewsController {
  constructor(private views: SavedViewsService) {}

  @Get()
  async list(@NestRequest() req: any, @Query('entity') entity?: string) {
    return this.views.list(ctx(req), cleanEntity(entity));
  }

  @Post()
  async create(@NestRequest() req: any, @Body() body: any) {
    return this.views.create(ctx(req), body ?? {});
  }

  @Put(':id')
  async update(@NestRequest() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: any) {
    return this.views.update(ctx(req), id, body ?? {});
  }

  @Delete(':id')
  async remove(@NestRequest() req: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.views.remove(ctx(req), id);
  }
}
