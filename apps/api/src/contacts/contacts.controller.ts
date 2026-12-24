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
import { ContactsService } from './contacts.service.js';
import { AuthGuard } from '../auth/auth.guard.js';
import { found } from '../common/db-helpers.js';

@Controller('contacts')
@UseGuards(AuthGuard)
export class ContactsController {
  constructor(private contacts: ContactsService, private recordTasks: RecordTasksService) {}

  @Get()
  async list(
    @NestRequest() req: any,
    @Query('company_id') companyId?: string,
    @Query('skip') skip?: string,
    @Query('take') take?: string
  ) {
    return this.contacts.getContacts(req.tenantId, {
      companyId,
      skip: skip ? parseInt(skip) : 0,
      take: take ? parseInt(take) || 1000 : 1000,
    });
  }

  /** One filtered, sorted page of people with the real total (CRM-34). */
  @Get('list')
  async page(@NestRequest() req: any, @Query() query: Record<string, string>) {
    const { skip, take, ...filters } = query;
    return this.contacts.list({ tenantId: req.tenantId, userId: req.userId }, filters, { skip: skip ? parseInt(skip) || 0 : 0, take: take ? parseInt(take) || 50 : 50 });
  }

  /** One task per selected contact (CRM-34), linked to it. */
  @Post('bulk-task')
  async bulkTask(@NestRequest() req: any, @Body() body: any) {
    const ctx = { tenantId: req.tenantId, userId: req.userId };
    return this.recordTasks.create(ctx, 'contact', await recordIds(body ?? {}, (f) => this.contacts.idsMatching(ctx, f)), body ?? {});
  }

  /** Hand over or delete the ticked people, or everyone a filter matches (CRM-34). */
  @Post('bulk')
  async bulk(@NestRequest() req: any, @Body() body: any) {
    return this.contacts.bulk({ tenantId: req.tenantId, userId: req.userId }, body ?? {});
  }

  @Post('import')
  async importContacts(@NestRequest() req: any, @Body() body: any) {
    return this.contacts.importContacts(req.tenantId, body, req.userId);
  }

  @Post()
  async create(
    @NestRequest() req: any,
    @Body()
    body: {
      company_id?: string;
      first_name: string;
      last_name?: string;
      email?: string;
      phone?: string;
      title?: string;
      department?: string;
    }
  ) {
    return this.contacts.createContact(req.tenantId, body, req.userId);
  }

  /** Contacts and companies matching a name, phone, email or GSTIN, for client pickers (CRM-28). */
  @Get('clients')
  async clients(@NestRequest() req: any, @Query('q') q?: string) {
    return this.contacts.searchClients(req.tenantId, q);
  }

  /** People that look like the one being typed. `hidden`: those the person's role does not show, only as "exists, owned by". */
  @Get('check-duplicates')
  async checkDuplicates(@NestRequest() req: any, @Query('phone') phone?: string, @Query('email') email?: string, @Query('phones') phones?: string, @Query('emails') emails?: string) {
    // phones and emails are comma-separated: every entry of a form is checked at once.
    const list = (v?: string) => (v ? v.split(',').map((x) => x.trim()).filter(Boolean).slice(0, 20) : []);
    const found = await this.contacts.getDuplicates(req.tenantId, { phone, email, phones: list(phones), emails: list(emails) });
    return { duplicates: found.filter((d) => !d.hidden), hidden: found.filter((d) => d.hidden) };
  }

  @Get(':id')
  async get(@NestRequest() req: any, @Param('id') id: string) {
    return found(await this.contacts.getContact(req.tenantId, id), 'Contact');
  }

  @Get(':id/related')
  async related(@NestRequest() req: any, @Param('id') id: string) {
    return found(await this.contacts.getRelated(req.tenantId, id), 'Contact');
  }

  @Put(':id')
  async update(
    @NestRequest() req: any,
    @Param('id') id: string,
    @Body() body: any
  ) {
    return found(await this.contacts.updateContact(req.tenantId, id, body, req.userId), 'Contact');
  }

  @Delete(':id')
  async delete(@NestRequest() req: any, @Param('id') id: string) {
    found((await this.contacts.deleteContact(req.tenantId, id, req.userId)) || null, 'Contact');
    return { deleted: true };
  }
}
