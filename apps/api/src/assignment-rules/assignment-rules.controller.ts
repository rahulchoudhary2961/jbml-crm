import {
  Body,
  Controller,
  ForbiddenException,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
  Request as NestRequest,
} from '@nestjs/common';
import { AssignmentRulesService } from './assignment-rules.service.js';
import { AuthGuard } from '../auth/auth.guard.js';
import { found } from '../common/db-helpers.js';
import { DatabaseService } from '../database/database.service.js';

@Controller('assignment-rules')
@UseGuards(AuthGuard)
export class AssignmentRulesController {
  constructor(
    private rules: AssignmentRulesService,
    private db: DatabaseService
  ) {}

  /** Only the owner and admins change who gets leads. */
  private async requireAdmin(req: any) {
    const r = await this.db.query('SELECT role FROM tenant_members() WHERE id = $1', [req.userId], { tenantId: req.tenantId });
    if (!['owner', 'admin'].includes(r.rows[0]?.role)) {
      throw new ForbiddenException('Only the owner or an admin can change assignment rules');
    }
  }

  @Post('apply-unassigned')
  async applyUnassigned(@NestRequest() req: any) {
    await this.requireAdmin(req);
    return this.rules.assignUnowned(req.tenantId);
  }

  @Get()
  async list(
    @NestRequest() req: any,
    @Query('skip') skip?: string,
    @Query('take') take?: string
  ) {
    return this.rules.getRules(req.tenantId, {
      skip: skip ? parseInt(skip) : 0,
      take: take ? parseInt(take) : 50,
    });
  }

  @Post()
  async create(@NestRequest() req: any, @Body() body: any) {
    await this.requireAdmin(req);
    return this.rules.createRule(req.tenantId, body);
  }

  @Get(':id')
  async get(@NestRequest() req: any, @Param('id') id: string) {
    return found(await this.rules.getRule(req.tenantId, id), 'Rule');
  }

  @Put(':id')
  async update(
    @NestRequest() req: any,
    @Param('id') id: string,
    @Body() body: any
  ) {
    await this.requireAdmin(req);
    return found(await this.rules.updateRule(req.tenantId, id, body), 'Rule');
  }

  @Delete(':id')
  async delete(@NestRequest() req: any, @Param('id') id: string) {
    await this.requireAdmin(req);
    found((await this.rules.deleteRule(req.tenantId, id)) || null, 'Rule');
    return { deleted: true };
  }

  @Post('apply/:leadId')
  async applyRules(
    @NestRequest() req: any,
    @Param('leadId') leadId: string,
    @Body() body: any
  ) {
    return this.rules.assignLead(req.tenantId, leadId, body.source);
  }
}
