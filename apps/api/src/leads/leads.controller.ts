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
import { LeadConversionService } from './lead-conversion.service.js';
import { AuthGuard } from '../auth/auth.guard.js';
import { found } from '../common/db-helpers.js';

@Controller('leads')
@UseGuards(AuthGuard)
export class LeadsController {
  constructor(
    private leads: LeadsService,
    private conversion: LeadConversionService
  ) {}

  @Get()
  async list(
    @NestRequest() req: any,
    @Query('skip') skip?: string,
    @Query('take') take?: string
  ) {
    return this.leads.getLeads(req.tenantId, {
      skip: skip ? parseInt(skip) || 0 : 0,
      take: take ? parseInt(take) || 1000 : 1000,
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
    return this.leads.createLead(req.tenantId, body, req.userId);
  }

  @Post('import')
  async importLeads(@NestRequest() req: any, @Body() body: any) {
    return this.leads.importLeads(req.tenantId, body);
  }

  @Post('bulk')
  async bulk(@NestRequest() req: any, @Body() body: any) {
    return this.leads.bulk(req.tenantId, body);
  }

  @Post(':id/convert')
  async convert(@NestRequest() req: any, @Param('id') leadId: string, @Body() body: any) {
    return this.conversion.convertLead(req.tenantId, leadId, body);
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
    return found(await this.leads.getLead(req.tenantId, id), 'Lead');
  }

  @Put(':id')
  async update(
    @NestRequest() req: any,
    @Param('id') id: string,
    @Body() body: any
  ) {
    return found(await this.leads.updateLead(req.tenantId, id, body), 'Lead');
  }

  @Delete(':id')
  async delete(@NestRequest() req: any, @Param('id') id: string) {
    found((await this.leads.deleteLead(req.tenantId, id)) || null, 'Lead');
    return { deleted: true };
  }

  @Post(':id/convert-to-contact')
  async convertToContact(
    @NestRequest() req: any,
    @Param('id') leadId: string,
    @Body() body: any
  ) {
    return this.conversion.convertLeadToContact(req.tenantId, leadId, body);
  }

  @Post(':id/convert-to-deal')
  async convertToDeal(
    @NestRequest() req: any,
    @Param('id') leadId: string,
    @Body() body: any
  ) {
    return this.conversion.convertLeadToDeal(req.tenantId, leadId, body);
  }

  @Post(':id/convert-to-quote')
  async convertToQuote(
    @NestRequest() req: any,
    @Param('id') leadId: string,
    @Body() body: any
  ) {
    return this.conversion.convertLeadToQuote(req.tenantId, leadId, body);
  }

  @Get(':id/conversion-status')
  async getConversionStatus(@NestRequest() req: any, @Param('id') leadId: string) {
    return this.conversion.getLeadConversionStatus(req.tenantId, leadId);
  }
}
