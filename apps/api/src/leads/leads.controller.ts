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
import { LeadTasksService } from './lead-tasks.service.js';
import { AuthGuard } from '../auth/auth.guard.js';
import { found } from '../common/db-helpers.js';

@Controller('leads')
@UseGuards(AuthGuard)
export class LeadsController {
  constructor(
    private leads: LeadsService,
    private conversion: LeadConversionService,
    private leadTasks: LeadTasksService
  ) {}

  /** One filtered, sorted page with the counts the tabs and chips show (CRM-03, CRM-21). */
  @Get()
  async list(@NestRequest() req: any, @Query() query: Record<string, string>) {
    const { skip, take, ...filters } = query;
    return this.leads.list({ tenantId: req.tenantId, userId: req.userId }, filters, {
      skip: skip ? parseInt(skip) || 0 : 0,
      take: take ? parseInt(take) || 25 : 25,
    });
  }

  /** All six columns of the Activities view in one request (CRM-33). */
  @Get('columns')
  async columns(@NestRequest() req: any, @Query() query: Record<string, string>) {
    const { take, ...filters } = query;
    return this.leads.columns({ tenantId: req.tenantId, userId: req.userId }, filters, take ? parseInt(take) || 25 : 25);
  }

  /** Leads on a month calendar by a date field (CRM-33). */
  @Get('calendar')
  async calendar(@NestRequest() req: any, @Query() query: Record<string, string>) {
    return this.leads.calendar({ tenantId: req.tenantId, userId: req.userId }, query);
  }

  /** Every person's counters side by side, for managers (CRM-32). */
  @Get('counters')
  async counters(@NestRequest() req: any, @Query() query: Record<string, string>) {
    return this.leads.countersByPerson({ tenantId: req.tenantId, userId: req.userId }, query);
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
      company_name?: string;
      title?: string;
      website?: string;
      city?: string;
      state_code?: string;
      expected_value?: number;
    }
  ) {
    return this.leads.createLead(req.tenantId, body, req.userId);
  }

  @Post('import')
  async importLeads(@NestRequest() req: any, @Body() body: any) {
    return this.leads.importLeads(req.tenantId, body, req.userId);
  }

  @Post('bulk')
  async bulk(@NestRequest() req: any, @Body() body: any) {
    return this.leads.bulk(req.tenantId, body, req.userId);
  }

  /** The leads a long group action will work through, fixed before it starts (CRM-25): the page then sends them in batches and can stop. */
  @Post('bulk-ids')
  async bulkIds(@NestRequest() req: any, @Body() body: any) {
    const ids = await this.leads.resolveIds({ tenantId: req.tenantId, userId: req.userId }, body);
    return { ids, total: ids.length };
  }

  /** The leads still being worked on: what switching to work without leads would convert (CRM-38). */
  @Get('active-ids')
  async activeIds(@NestRequest() req: any) {
    return this.conversion.activeLeadIds(req);
  }

  /** Convert many leads with the same choices; leads that cannot convert are skipped and named. */
  @Post('bulk-convert')
  async bulkConvert(@NestRequest() req: any, @Body() body: any) {
    const ctx = { tenantId: req.tenantId, userId: req.userId };
    return this.conversion.convertMany(ctx, await this.leads.resolveIds(ctx, body), body?.options);
  }

  /** One task per selected lead, linked to it. */
  @Post('bulk-task')
  async bulkTask(@NestRequest() req: any, @Body() body: any) {
    return this.leadTasks.createForLeads({ tenantId: req.tenantId, userId: req.userId }, body);
  }

  @Get(':id/observers')
  async observers(@NestRequest() req: any, @Param('id') id: string) {
    return { observers: await this.leads.getObservers(req.tenantId, id) };
  }

  @Put(':id/observers')
  async setObservers(@NestRequest() req: any, @Param('id') id: string, @Body() body: { user_ids?: string[] }) {
    return { observers: await this.leads.setObservers({ tenantId: req.tenantId, userId: req.userId }, id, body?.user_ids) };
  }

  @Post('merge')
  async merge(@NestRequest() req: any, @Body() body: any) {
    return this.leads.merge({ tenantId: req.tenantId, userId: req.userId }, body);
  }

  @Get(':id/timeline')
  async timeline(@NestRequest() req: any, @Param('id') id: string) {
    return this.leads.getTimeline(req.tenantId, id);
  }

  @Post(':id/notes')
  async addNote(@NestRequest() req: any, @Param('id') id: string, @Body() body: { body?: string }) {
    return this.leads.addNote({ tenantId: req.tenantId, userId: req.userId }, id, body?.body);
  }

  @Post(':id/convert')
  async convert(@NestRequest() req: any, @Param('id') leadId: string, @Body() body: any) {
    return this.conversion.convertLead({ tenantId: req.tenantId, userId: req.userId }, leadId, body);
  }

  @Get(':id/convert-preview')
  async convertPreview(@NestRequest() req: any, @Param('id') leadId: string) {
    return this.conversion.preview(req.tenantId, leadId, req.userId);
  }

  @Get('check-duplicates')
  async checkDuplicates(
    @NestRequest() req: any,
    @Query('phone') phone?: string,
    @Query('email') email?: string,
    @Query('gstin') gstin?: string,
    @Query('phones') phones?: string,
    @Query('emails') emails?: string
  ) {
    // phones and emails are comma-separated: every entry of a form is checked at once.
    const list = (v?: string) => (v ? v.split(',').map((x) => x.trim()).filter(Boolean).slice(0, 20) : []);
    const duplicates = await this.leads.getDuplicates(req.tenantId, phone, email, gstin, undefined, { phones: list(phones), emails: list(emails) });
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
    return found(await this.leads.updateLead(req.tenantId, id, body, req.userId), 'Lead');
  }

  @Delete(':id')
  async delete(@NestRequest() req: any, @Param('id') id: string) {
    found((await this.leads.deleteLead(req.tenantId, id, req.userId)) || null, 'Lead');
    return { deleted: true };
  }

  @Get(':id/conversion-status')
  async getConversionStatus(@NestRequest() req: any, @Param('id') leadId: string) {
    return this.conversion.getLeadConversionStatus(req.tenantId, leadId);
  }
}
