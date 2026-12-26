import { Body, Controller, Delete, Get, Param, Post, Put, Query, UseGuards, Request as NestRequest } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { ExceptionsService } from './exceptions.service.js';

const ctx = (req: any) => ({ tenantId: req.tenantId as string, userId: req.userId as string });

/** The exceptions list in CRM settings (CRM-35). */
@Controller('crm-exceptions')
@UseGuards(AuthGuard)
export class ExceptionsController {
  constructor(private exceptions: ExceptionsService) {}

  @Get()
  async list(@NestRequest() req: any, @Query() query: Record<string, string>) {
    return this.exceptions.list(ctx(req), query);
  }

  @Post()
  async add(@NestRequest() req: any, @Body() body: any) {
    return this.exceptions.add(ctx(req), body ?? {});
  }

  @Post('from-deal/:dealId')
  async addFromDeal(@NestRequest() req: any, @Param('dealId') dealId: string) {
    return this.exceptions.addFromDeal(ctx(req), dealId);
  }

  @Post('remove')
  async removeMany(@NestRequest() req: any, @Body() body: any) {
    return this.exceptions.remove(ctx(req), body?.ids);
  }

  @Put(':id')
  async comment(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.exceptions.setComment(ctx(req), id, body?.comment);
  }

  @Delete(':id')
  async remove(@NestRequest() req: any, @Param('id') id: string) {
    return this.exceptions.remove(ctx(req), [id]);
  }
}
