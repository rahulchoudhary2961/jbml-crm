import { Body, Controller, Get, Post, Query, UseGuards, Request as NestRequest } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { isAdmin, requireAdmin } from '../common/admin.js';
import { DatabaseService } from '../database/database.service.js';
import { RecycleBinService } from './recycle-bin.service.js';

/** The recycle bin (CRM-29). */
@Controller('recycle-bin')
@UseGuards(AuthGuard)
export class RecycleBinController {
  constructor(private bin: RecycleBinService, private db: DatabaseService) {}
  private ctx = (req: any) => ({ tenantId: req.tenantId as string, userId: req.userId as string });

  @Get()
  async list(@NestRequest() req: any, @Query('type') type?: string, @Query('q') q?: string) {
    return { ...(await this.bin.list(this.ctx(req), await isAdmin(this.db, req.tenantId, req.userId), { type, q })), admin: await isAdmin(this.db, req.tenantId, req.userId) };
  }

  @Post('restore')
  async restore(@NestRequest() req: any, @Body() body: { items?: unknown }) {
    return this.bin.restore(this.ctx(req), await isAdmin(this.db, req.tenantId, req.userId), body?.items);
  }

  @Post('purge')
  async purge(@NestRequest() req: any, @Body() body: { items?: unknown; all?: unknown }) {
    await requireAdmin(this.db, req, 'destroy records in the recycle bin');
    return this.bin.purge(this.ctx(req), body);
  }
}
