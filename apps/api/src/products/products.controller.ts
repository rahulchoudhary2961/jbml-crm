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
import { ProductsService } from './products.service.js';
import { AuthGuard } from '../auth/auth.guard.js';
import { found } from '../common/db-helpers.js';

@Controller('products')
@UseGuards(AuthGuard)
export class ProductsController {
  constructor(private products: ProductsService) {}

  @Get()
  async list(
    @NestRequest() req: any,
    @Query('skip') skip?: string,
    @Query('take') take?: string
  ) {
    return this.products.getProducts(req.tenantId, {
      skip: skip ? parseInt(skip) : 0,
      take: take ? parseInt(take) || 1000 : 1000,
    });
  }

  @Post()
  async create(@NestRequest() req: any, @Body() body: any) {
    return this.products.createProduct(req.tenantId, body);
  }

  @Get(':id')
  async get(@NestRequest() req: any, @Param('id') id: string) {
    return found(await this.products.getProduct(req.tenantId, id), 'Product');
  }

  @Put(':id')
  async update(
    @NestRequest() req: any,
    @Param('id') id: string,
    @Body() body: any
  ) {
    return found(await this.products.updateProduct(req.tenantId, id, body), 'Product');
  }

  @Delete(':id')
  async delete(@NestRequest() req: any, @Param('id') id: string) {
    found((await this.products.deleteProduct(req.tenantId, id)) || null, 'Product');
    return { deleted: true };
  }
}
