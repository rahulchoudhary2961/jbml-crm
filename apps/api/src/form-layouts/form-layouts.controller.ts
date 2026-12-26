import { Body, Controller, Delete, Get, Param, Post, Put, Query, UseGuards, Request as NestRequest } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { requireRight } from '../common/access.js';
import { DatabaseService } from '../database/database.service.js';
import { FormLayoutsService } from './form-layouts.service.js';
import { NamedLayoutsService } from './named-layouts.service.js';

/** Form layouts (ADM-13). Everyone reads the layout that applies to them; admins set the company's; people set their own when allowed. */
@Controller('form-layouts')
@UseGuards(AuthGuard)
export class FormLayoutsController {
  constructor(private layouts: FormLayoutsService, private db: DatabaseService, private named: NamedLayoutsService) {}
  private ctx = (req: any) => ({ tenantId: req.tenantId as string, userId: req.userId as string });

  private manage = (req: any) => requireRight(this.db, req, 'layout', 'manage form layouts');

  @Get()
  async get(@NestRequest() req: any, @Query('entity') entity: string, @Query('pipeline_id') pipelineId?: string, @Query('scope') scope?: string) {
    return this.layouts.get(this.ctx(req), entity, pipelineId, scope === 'standard' || scope === 'me' ? scope : 'effective');
  }

  @Put('standard')
  async saveStandard(@NestRequest() req: any, @Body() body: any) {
    await requireRight(this.db, req, 'layout', 'change the company’s form layouts');
    return this.layouts.saveStandard(this.ctx(req), body);
  }

  @Put('me')
  async savePersonal(@NestRequest() req: any, @Body() body: any) {
    return this.layouts.savePersonal(this.ctx(req), body);
  }

  /** Switches the form this person sees: the standard layout, their own, or one they were given. */
  @Put('choice')
  async choose(@NestRequest() req: any, @Body() body: any) {
    return this.named.choose(this.ctx(req), body ?? {});
  }

  @Get('named')
  async listNamed(@NestRequest() req: any, @Query('entity') entity: string) {
    await this.manage(req);
    return this.named.list(this.ctx(req), entity);
  }

  @Get('named/:id')
  async oneNamed(@NestRequest() req: any, @Param('id') id: string) {
    await this.manage(req);
    return this.named.one(this.ctx(req), id);
  }

  @Post('named')
  async createNamed(@NestRequest() req: any, @Body() body: any) {
    await this.manage(req);
    return this.named.create(this.ctx(req), body ?? {});
  }

  @Put('named/:id')
  async updateNamed(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    await this.manage(req);
    return this.named.update(this.ctx(req), id, body ?? {});
  }

  @Delete('named/:id')
  async removeNamed(@NestRequest() req: any, @Param('id') id: string) {
    await this.manage(req);
    return this.named.remove(this.ctx(req), id);
  }

  @Put('settings')
  async settings(@NestRequest() req: any, @Body() body: { entity?: string; allow_personal?: boolean }) {
    await requireRight(this.db, req, 'layout', 'change the company’s form layouts');
    return this.layouts.setAllowPersonal(this.ctx(req), body?.entity, body?.allow_personal);
  }

  @Delete()
  async reset(@NestRequest() req: any, @Query('entity') entity: string, @Query('scope') scope: string, @Query('pipeline_id') pipelineId?: string) {
    if (scope !== 'me') await requireRight(this.db, req, 'layout', 'change the company’s form layouts');
    return this.layouts.reset(this.ctx(req), entity, pipelineId, scope === 'me' ? 'me' : 'standard');
  }
}
