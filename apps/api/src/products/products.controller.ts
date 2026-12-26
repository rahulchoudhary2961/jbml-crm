import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
  ForbiddenException,
  UseGuards,
  Request as NestRequest,
} from '@nestjs/common';
import { ProductsService } from './products.service.js';
import { AuthGuard } from '../auth/auth.guard.js';
import { found } from '../common/db-helpers.js';
import { hasRight } from '../common/access.js';
import { DatabaseService } from '../database/database.service.js';

@Controller('products')
@UseGuards(AuthGuard)
export class ProductsController {
  constructor(private products: ProductsService, private db: DatabaseService) {}

  /** The purchase price goes only to people with that right (CRM-09). */
  private async seesCostFor(req: any, body: any) {
    const ok = await this.seesCost(req);
    if (!ok && body?.purchase_price_in_paise !== undefined) throw new ForbiddenException('You do not have permission to set the purchase price');
    return ok;
  }

  private seesCost(req: any) {
    return hasRight(this.db, { tenantId: req.tenantId, userId: req.userId }, 'purchase_price');
  }

  @Get()
  async list(
    @NestRequest() req: any,
    @Query('skip') skip?: string,
    @Query('take') take?: string
  ) {
    return this.products.getProducts(req.tenantId, {
      skip: skip ? parseInt(skip) : 0,
      take: take ? parseInt(take) || 1000 : 1000,
    }, await this.seesCost(req));
  }

  /** The whole catalogue as Excel or CSV (the export right). */
  @Get('export')
  async exportFile(@NestRequest() req: any, @Query() query: Record<string, string>) {
    return this.products.exportFile(req.tenantId, query, await this.seesCost(req));
  }

  /** Products from a sheet (the import right, and the right to add products). */
  @Post('import')
  async importRows(@NestRequest() req: any, @Body() body: any) {
    return this.products.importRows(req.tenantId, body ?? {}, await this.seesCost(req));
  }

  @Post()
  async create(@NestRequest() req: any, @Body() body: any) {
    return this.products.createProduct(req.tenantId, body, await this.seesCostFor(req, body));
  }

  @Get(':id')
  async get(@NestRequest() req: any, @Param('id') id: string) {
    return found(await this.products.getProduct(req.tenantId, id, await this.seesCost(req)), 'Product');
  }

  @Put(':id')
  async update(
    @NestRequest() req: any,
    @Param('id') id: string,
    @Body() body: any
  ) {
    return found(await this.products.updateProduct(req.tenantId, id, body, await this.seesCostFor(req, body)), 'Product');
  }

  @Delete(':id')
  async delete(@NestRequest() req: any, @Param('id') id: string) {
    found((await this.products.deleteProduct(req.tenantId, id)) || null, 'Product');
    return { deleted: true };
  }
}
