import { Body, Controller, Delete, Get, Param, Post, Put, Request as NestRequest, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { requireAdmin } from '../common/admin.js';
import { DatabaseService } from '../database/database.service.js';
import { AccessService } from './access.service.js';

const ctx = (req: any) => ({ tenantId: req.tenantId as string, userId: req.userId as string });

/** Roles and permissions for CRM (ADM-05). Everyone can ask what they may do; only the owner and admins edit roles. */
@Controller('access')
@UseGuards(AuthGuard)
export class AccessController {
  constructor(private access: AccessService, private db: DatabaseService) {}

  private admin = (req: any) => requireAdmin(this.db, req, 'manage roles and permissions');

  @Get('me')
  me(@NestRequest() req: any) {
    return this.access.me(ctx(req));
  }

  @Get('roles')
  async list(@NestRequest() req: any) {
    await this.admin(req);
    return this.access.list(ctx(req));
  }

  @Post('roles')
  async create(@NestRequest() req: any, @Body() body: any) {
    await this.admin(req);
    return this.access.create(ctx(req), body);
  }

  @Put('roles/:id')
  async update(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    await this.admin(req);
    return this.access.update(ctx(req), id, body);
  }

  @Delete('roles/:id')
  async remove(@NestRequest() req: any, @Param('id') id: string) {
    await this.admin(req);
    return this.access.remove(ctx(req), id);
  }

  @Put('roles/:id/default')
  async setDefault(@NestRequest() req: any, @Param('id') id: string) {
    await this.admin(req);
    return this.access.setDefault(ctx(req), id);
  }

  @Get('members/:userId/effective')
  async effective(@NestRequest() req: any, @Param('userId') userId: string) {
    await this.admin(req);
    return this.access.effective(ctx(req), userId);
  }

  @Put('members/:userId')
  async setMemberRoles(@NestRequest() req: any, @Param('userId') userId: string, @Body() body: { role_ids?: unknown }) {
    await this.admin(req);
    return this.access.setMemberRoles(ctx(req), userId, body?.role_ids);
  }
}
