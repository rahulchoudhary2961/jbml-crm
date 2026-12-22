import { Body, Controller, Delete, Get, Param, Post, Put, Query, UseGuards, Request as NestRequest } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { CurrenciesService } from './currencies.service.js';

const ctx = (req: any) => ({ tenantId: req.tenantId as string, userId: req.userId as string });

/** Settings → Currencies (CRM-42). */
@Controller('currencies')
@UseGuards(AuthGuard)
export class CurrenciesController {
  constructor(private currencies: CurrenciesService) {}

  @Get()
  list(@NestRequest() req: any, @Query('active') active?: string) {
    return this.currencies.list(ctx(req), active !== 'true');
  }
  @Post()
  create(@NestRequest() req: any, @Body() body: any) {
    return this.currencies.create(ctx(req), body ?? {});
  }
  @Put(':code')
  update(@NestRequest() req: any, @Param('code') code: string, @Body() body: any) {
    return this.currencies.update(ctx(req), code, body ?? {});
  }
  @Delete(':code')
  remove(@NestRequest() req: any, @Param('code') code: string) {
    return this.currencies.remove(ctx(req), code);
  }
  @Get(':code/rates')
  rates(@NestRequest() req: any, @Param('code') code: string) {
    return this.currencies.rates(ctx(req), code);
  }
  @Post(':code/rates')
  setRate(@NestRequest() req: any, @Param('code') code: string, @Body() body: any) {
    return this.currencies.setRate(ctx(req), code, body ?? {});
  }
  @Delete(':code/rates/:date')
  removeRate(@NestRequest() req: any, @Param('code') code: string, @Param('date') date: string) {
    return this.currencies.removeRate(ctx(req), code, date);
  }
}

/** Settings → Units of measurement (CRM-42). */
@Controller('units')
@UseGuards(AuthGuard)
export class UnitsController {
  constructor(private currencies: CurrenciesService) {}

  @Get()
  list(@NestRequest() req: any) {
    return this.currencies.units(ctx(req));
  }
  @Post()
  add(@NestRequest() req: any, @Body() body: any) {
    return this.currencies.addUnit(ctx(req), body ?? {});
  }
  @Put('order')
  reorder(@NestRequest() req: any, @Body() body: any) {
    return this.currencies.reorderUnits(ctx(req), body?.ids);
  }
  @Put(':id')
  update(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.currencies.updateUnit(ctx(req), id, body ?? {});
  }
  @Delete(':id')
  remove(@NestRequest() req: any, @Param('id') id: string) {
    return this.currencies.removeUnit(ctx(req), id);
  }
}
