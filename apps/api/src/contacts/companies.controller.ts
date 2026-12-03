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
      take: take ? parseInt(take) : 50,
    });
  }

  @Post()
  async create(@NestRequest() req: any, @Body() body: any) {
    return this.companies.createCompany(req.tenantId, body);
  }

  @Get(':id')
  async get(@NestRequest() req: any, @Param('id') id: string) {
    return this.companies.getCompany(req.tenantId, id);
  }

  @Put(':id')
  async update(
    @NestRequest() req: any,
    @Param('id') id: string,
    @Body() body: any
  ) {
    return this.companies.updateCompany(req.tenantId, id, body);
  }

  @Delete(':id')
  async delete(@NestRequest() req: any, @Param('id') id: string) {
    const deleted = await this.companies.deleteCompany(req.tenantId, id);
    return { deleted };
  }
}
