import { Body, Controller, Delete, Get, NotFoundException, Param, Post, Put, Query, UseGuards, Request as NestRequest } from '@nestjs/common';
import { InvoicesService } from './invoices.service.js';
import { DocumentImportService } from './document-import.service.js';
import { AuthGuard } from '../auth/auth.guard.js';
import { found } from '../common/db-helpers.js';

/** GST quotes and invoices (CRM-09, CRM-11). */
@Controller('invoices')
@UseGuards(AuthGuard)
export class InvoicesController {
  constructor(private invoices: InvoicesService, private importer: DocumentImportService) {}

  /** One filtered, sorted page of quotes or invoices with the real total and the money figures (CRM-34). */
  @Get('list')
  async page(@NestRequest() req: any, @Query() query: Record<string, string>) {
    const { skip, take, ...filters } = query;
    return this.invoices.list({ tenantId: req.tenantId, userId: req.userId }, filters, { skip: skip ? parseInt(skip) || 0 : 0, take: take ? parseInt(take) || 50 : 50 });
  }

  /** The board: every stage with its first cards and its total (CRM-39). */
  @Get('board')
  async board(@NestRequest() req: any, @Query() query: Record<string, string>) {
    const { take, ...filters } = query;
    return this.invoices.board({ tenantId: req.tenantId, userId: req.userId }, filters, take ? parseInt(take) || 25 : 25);
  }

  /** The deadline view: documents in work by their due or valid-until date (CRM-39). */
  @Get('deadlines')
  async deadlines(@NestRequest() req: any, @Query() query: Record<string, string>) {
    const { take, ...filters } = query;
    return this.invoices.deadlines({ tenantId: req.tenantId, userId: req.userId }, filters, take ? parseInt(take) || 25 : 25);
  }

  /** Quotes or invoices from a sheet (CRM-34, CRM-39). `kind` says which. */
  @Post('import')
  async importRows(@NestRequest() req: any, @Body() body: any) {
    return this.importer.importRows({ tenantId: req.tenantId, userId: req.userId }, body ?? {});
  }

  /** Hand over many, or delete quotes (CRM-34). */
  @Post('bulk')
  async bulk(@NestRequest() req: any, @Body() body: any) {
    return this.invoices.bulk({ tenantId: req.tenantId, userId: req.userId }, body ?? {});
  }

  @Get()
  async list(
    @NestRequest() req: any,
    @Query('skip') skip?: string,
    @Query('take') take?: string,
    @Query('type') type?: string,
    @Query('status') status?: string
  ) {
    return this.invoices.getInvoices(req.tenantId, {
      skip: skip ? parseInt(skip) || 0 : 0,
      take: take ? parseInt(take) || 500 : 500,
      type: type || 'invoice',
      status,
    });
  }

  @Post()
  async create(@NestRequest() req: any, @Body() body: any) {
    return this.invoices.createInvoice(req.tenantId, body, req.userId);
  }

  /** The sets of legal details a customer can be billed with (CRM-08). */
  @Get('bill-choices')
  async billChoices(@NestRequest() req: any, @Query('contact_id') contact_id?: string, @Query('company_id') company_id?: string) {
    return this.invoices.billChoices(req.tenantId, { contact_id, company_id });
  }

  @Get(':id')
  async get(@NestRequest() req: any, @Param('id') id: string) {
    const invoice = await this.invoices.getInvoice(req.tenantId, id);
    if (!invoice) throw new NotFoundException('Invoice not found');
    return invoice;
  }

  @Put(':id')
  async update(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.invoices.updateInvoice(req.tenantId, id, body, req.userId);
  }

  @Delete(':id')
  async remove(@NestRequest() req: any, @Param('id') id: string) {
    return this.invoices.removeInvoice(req.tenantId, id, req.userId);
  }

  @Post(':id/convert')
  async convert(@NestRequest() req: any, @Param('id') id: string) {
    return this.invoices.convertQuote(req.tenantId, id, req.userId);
  }

  @Post(':id/line-items')
  async addLineItem(@NestRequest() req: any, @Param('id') invoiceId: string, @Body() body: any) {
    return this.invoices.addLineItem(req.tenantId, invoiceId, body);
  }

  @Get(':id/line-items')
  async getLineItems(@NestRequest() req: any, @Param('id') invoiceId: string) {
    return this.invoices.getLineItems(req.tenantId, invoiceId);
  }

  @Put(':id/line-items/:itemId')
  async updateLineItem(@NestRequest() req: any, @Param('id') id: string, @Param('itemId') itemId: string, @Body() body: any) {
    return this.invoices.updateLineItem(req.tenantId, id, itemId, body ?? {});
  }

  @Delete(':id/line-items/:itemId')
  async deleteLineItem(@NestRequest() req: any, @Param('id') id: string, @Param('itemId') itemId: string) {
    return this.invoices.deleteLineItem(req.tenantId, id, itemId);
  }

  /** Move to a stage (CRM-39). */
  @Put(':id/stage')
  async moveStage(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.invoices.moveToStage({ tenantId: req.tenantId, userId: req.userId }, id, body?.stage_id);
  }

  /** Set the status by name, under the same rules as choosing its stage (CRM-39). */
  @Put(':id/status')
  async updateStatus(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return found(await this.invoices.updateInvoiceStatus(req.tenantId, id, body?.status, req.userId), 'Quote or invoice');
  }

  @Post(':id/payments')
  async recordPayment(@NestRequest() req: any, @Param('id') invoiceId: string, @Body() body: any) {
    return this.invoices.recordPayment(req.tenantId, invoiceId, body);
  }
}
