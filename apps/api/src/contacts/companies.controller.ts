import { RecordTasksService } from '../tasks/record-tasks.service.js';
import { recordIds } from '../common/bulk.js';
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
import { CompaniesService } from './companies.service.js';
import { AuthGuard } from '../auth/auth.guard.js';
import { found } from '../common/db-helpers.js';

@Controller('companies')
@UseGuards(AuthGuard)
export class CompaniesController {
  constructor(private companies: CompaniesService, private recordTasks: RecordTasksService) {}

  /** One filtered, sorted page of companies with the real total (CRM-34). */
  @Get('list')
  async page(@NestRequest() req: any, @Query() query: Record<string, string>) {
    const { skip, take, ...filters } = query;
    return this.companies.list({ tenantId: req.tenantId, userId: req.userId }, filters, { skip: skip ? parseInt(skip) || 0 : 0, take: take ? parseInt(take) || 50 : 50 });
  }

  /** Hand over or delete the ticked companies, or every one a filter matches (CRM-34). */
  /** One task per selected company (CRM-34), linked to it. */
  @Post('bulk-task')
  async bulkTask(@NestRequest() req: any, @Body() body: any) {
    const ctx = { tenantId: req.tenantId, userId: req.userId };
    return this.recordTasks.create(ctx, 'company', await recordIds(body ?? {}, (f) => this.companies.idsMatching(ctx, f)), body ?? {});
  }

  @Post('bulk')
  async bulk(@NestRequest() req: any, @Body() body: any) {
    return this.companies.bulk({ tenantId: req.tenantId, userId: req.userId }, body ?? {});
  }

  @Get()
  async list(
    @NestRequest() req: any,
    @Query('skip') skip?: string,
    @Query('take') take?: string
  ) {
    return this.companies.getCompanies(req.tenantId, {
      skip: skip ? parseInt(skip) : 0,
      take: take ? parseInt(take) || 1000 : 1000,
    });
  }

  @Post()
  async create(@NestRequest() req: any, @Body() body: any) {
    return this.companies.createCompany(req.tenantId, body, req.userId);
  }

  @Get('check-duplicates')
  async checkDuplicates(@NestRequest() req: any, @Query('name') name?: string, @Query('gstin') gstin?: string) {
    return { duplicates: await this.companies.getDuplicates(req.tenantId, { name, gstin }) };
  }

  @Get(':id/related')
  async related(@NestRequest() req: any, @Param('id') id: string) {
    return found(await this.companies.getRelated(req.tenantId, id), 'Company');
  }

  @Get(':id')
  async get(@NestRequest() req: any, @Param('id') id: string) {
    return found(await this.companies.getCompany(req.tenantId, id), 'Company');
  }

  @Put(':id')
  async update(
    @NestRequest() req: any,
    @Param('id') id: string,
    @Body() body: any
  ) {
    return found(await this.companies.updateCompany(req.tenantId, id, body, req.userId), 'Company');
  }

  @Delete(':id')
  async delete(@NestRequest() req: any, @Param('id') id: string) {
    found((await this.companies.deleteCompany(req.tenantId, id, req.userId)) || null, 'Company');
    return { deleted: true };
  }
}
