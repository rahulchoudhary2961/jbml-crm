import {
  Body,
  Controller,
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

@Controller('assignment-rules')
@UseGuards(AuthGuard)
export class AssignmentRulesController {
  constructor(private rules: AssignmentRulesService) {}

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
    return this.rules.createRule(req.tenantId, body);
  }

  @Get(':id')
  async get(@NestRequest() req: any, @Param('id') id: string) {
    return this.rules.getRule(req.tenantId, id);
  }

  @Put(':id')
  async update(
    @NestRequest() req: any,
    @Param('id') id: string,
    @Body() body: any
  ) {
    return this.rules.updateRule(req.tenantId, id, body);
  }

  @Delete(':id')
  async delete(@NestRequest() req: any, @Param('id') id: string) {
    const deleted = await this.rules.deleteRule(req.tenantId, id);
    return { deleted };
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
