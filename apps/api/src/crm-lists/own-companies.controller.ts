import { Body, Controller, Delete, Get, Param, Post, Put, UseGuards, Request as NestRequest } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { OwnCompaniesService } from './own-companies.service.js';

const ctx = (req: any) => ({ tenantId: req.tenantId as string, userId: req.userId as string });

/** The account's own companies, who sell on quotes and invoices (CRM-11). */
@Controller('own-companies')
@UseGuards(AuthGuard)
export class OwnCompaniesController {
  constructor(private own: OwnCompaniesService) {}

  @Get()
  list(@NestRequest() req: any) {
    return this.own.list(ctx(req));
  }

  @Post()
  create(@NestRequest() req: any, @Body() body: any) {
    return this.own.save(ctx(req), null, body);
  }

  @Put('default')
  setDefault(@NestRequest() req: any, @Body() body: any) {
    return this.own.setDefault(ctx(req), body?.id ?? null);
  }

  @Put(':id')
  update(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.own.save(ctx(req), id, body);
  }

  @Delete(':id')
  remove(@NestRequest() req: any, @Param('id') id: string) {
    return this.own.remove(ctx(req), id);
  }
}
