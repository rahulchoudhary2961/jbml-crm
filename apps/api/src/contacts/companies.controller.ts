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
  constructor(private companies: CompaniesService) {}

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
