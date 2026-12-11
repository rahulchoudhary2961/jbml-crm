import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
  Request as NestRequest,
} from '@nestjs/common';
import { InvoicesService } from './invoices.service.js';
import { AuthGuard } from '../auth/auth.guard.js';
import { found } from '../common/db-helpers.js';

@Controller('invoices')
@UseGuards(AuthGuard)
export class InvoicesController {
  constructor(private invoices: InvoicesService) {}

  @Get()
  async list(
    @NestRequest() req: any,
    @Query('skip') skip?: string,
    @Query('take') take?: string,
    @Query('type') type?: string,
    @Query('status') status?: string
  ) {
    return this.invoices.getInvoices(req.tenantId, {
      skip: skip ? parseInt(skip) : 0,
      take: take ? parseInt(take) : 50,
      type: (type as any) || 'invoice',
      status,
    });
  }

  @Post()
  async create(@NestRequest() req: any, @Body() body: any) {
    return this.invoices.createInvoice(req.tenantId, body);
  }

  @Get(':id')
  async get(@NestRequest() req: any, @Param('id') id: string) {
    const invoice = await this.invoices.getInvoice(req.tenantId, id);
    if (!invoice) throw new NotFoundException('Invoice not found');
    return invoice;
  }

  @Post(':id/line-items')
  async addLineItem(
    @NestRequest() req: any,
    @Param('id') invoiceId: string,
    @Body() body: any
  ) {
    return this.invoices.addLineItem(req.tenantId, invoiceId, body);
  }

  @Get(':id/line-items')
  async getLineItems(@NestRequest() req: any, @Param('id') invoiceId: string) {
    return this.invoices.getLineItems(req.tenantId, invoiceId);
  }

  @Put(':id/status')
  async updateStatus(
    @NestRequest() req: any,
    @Param('id') id: string,
    @Body() body: any
  ) {
    return found(await this.invoices.updateInvoiceStatus(req.tenantId, id, body.status), 'Invoice');
  }

  @Post(':id/payments')
  async recordPayment(
    @NestRequest() req: any,
    @Param('id') invoiceId: string,
    @Body() body: any
  ) {
    return this.invoices.recordPayment(req.tenantId, invoiceId, body);
  }
}
