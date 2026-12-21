import { Body, Controller, Delete, Get, Param, Post, Put, UseGuards, Request as NestRequest } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { RecordProductsService } from './record-products.service.js';

const ctx = (req: any) => ({ tenantId: req.tenantId as string, userId: req.userId as string });

/** Products on leads and deals (CRM-09). `kind` is "deals" or "leads". */
@Controller('record-products')
@UseGuards(AuthGuard)
export class RecordProductsController {
  constructor(private products: RecordProductsService) {}

  /** Which columns the product table shows for this person. */
  @Get('columns')
  columns(@NestRequest() req: any) {
    return this.products.getColumns(ctx(req));
  }

  @Put('columns')
  saveColumns(@NestRequest() req: any, @Body() body: any) {
    return this.products.saveColumns(ctx(req), body ?? {});
  }

  @Get(':kind/:id')
  get(@NestRequest() req: any, @Param('kind') kind: string, @Param('id') id: string) {
    return this.products.get(ctx(req), kind, id);
  }

  @Post(':kind/:id/lines')
  add(@NestRequest() req: any, @Param('kind') kind: string, @Param('id') id: string, @Body() body: any) {
    return this.products.addLine(ctx(req), kind, id, body ?? {});
  }

  @Put(':kind/:id/order')
  order(@NestRequest() req: any, @Param('kind') kind: string, @Param('id') id: string, @Body() body: any) {
    return this.products.reorder(ctx(req), kind, id, body?.ids);
  }

  /** Switch the amount back to the products' total. */
  @Post(':kind/:id/use-total')
  useTotal(@NestRequest() req: any, @Param('kind') kind: string, @Param('id') id: string) {
    return this.products.useProductsTotal(ctx(req), kind, id);
  }

  @Put(':kind/:id/lines/:lineId')
  update(@NestRequest() req: any, @Param('kind') kind: string, @Param('id') id: string, @Param('lineId') lineId: string, @Body() body: any) {
    return this.products.updateLine(ctx(req), kind, id, lineId, body ?? {});
  }

  @Delete(':kind/:id/lines/:lineId')
  remove(@NestRequest() req: any, @Param('kind') kind: string, @Param('id') id: string, @Param('lineId') lineId: string) {
    return this.products.removeLine(ctx(req), kind, id, lineId);
  }
}
