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
import { LeadsService } from './leads.service.js';
import { AuthGuard } from '../auth/auth.guard.js';

@Controller('leads')
@UseGuards(AuthGuard)
export class LeadsController {
  constructor(private leads: LeadsService) {}

  @Get()
  async list(
    @NestRequest() req: any,
    @Query('skip') skip?: string,
    @Query('take') take?: string
  ) {
    return this.leads.getLeads(req.tenantId, {
      skip: skip ? parseInt(skip) : 0,
      take: take ? parseInt(take) : 50,
    });
  }

  @Post()
  async create(
    @NestRequest() req: any,
    @Body() body: {
      name: string;
      email?: string;
      phone?: string;
      source?: string;
      gstin?: string;
      owner_id?: string;
    }
  ) {
    return this.leads.createLead(req.tenantId, body);
  }

  @Get('check-duplicates')
  async checkDuplicates(
    @NestRequest() req: any,
    @Query('phone') phone?: string,
    @Query('email') email?: string,
    @Query('gstin') gstin?: string
  ) {
    const duplicates = await this.leads.getDuplicates(
      req.tenantId,
      phone,
      email,
      gstin
    );
    return { duplicates };
  }

  @Get(':id')
  async get(@NestRequest() req: any, @Param('id') id: string) {
    return this.leads.getLead(req.tenantId, id);
  }

  @Put(':id')
  async update(
    @NestRequest() req: any,
    @Param('id') id: string,
    @Body() body: any
  ) {
    return this.leads.updateLead(req.tenantId, id, body);
  }

  @Delete(':id')
  async delete(@NestRequest() req: any, @Param('id') id: string) {
    const deleted = await this.leads.deleteLead(req.tenantId, id);
    return { deleted };
  }
}
