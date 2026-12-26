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
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ProductsService } from './products.service.js';
import { MAX_PHOTO_BYTES, PhotosService } from './photos.service.js';
import { SectionsService } from './sections.service.js';
import { readBody } from '../documents/raw-body.js';
import { sendFile } from '../documents/send-file.js';
import { AuthGuard } from '../auth/auth.guard.js';
import { found } from '../common/db-helpers.js';
import { hasRight } from '../common/access.js';
import { DatabaseService } from '../database/database.service.js';

@Controller('products')
@UseGuards(AuthGuard)
export class ProductsController {
  constructor(private products: ProductsService, private sections: SectionsService, private photos: PhotosService, private db: DatabaseService) {}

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
    @Query('take') take?: string,
    @Query('q') q?: string,
    @Query('section') section?: string
  ) {
    return this.products.getProducts(req.tenantId, {
      skip: Math.max(0, parseInt(skip ?? '') || 0),
      take: Math.min(Math.max(1, parseInt(take ?? '') || 1000), 1000),
      q,
      section,
    }, await this.seesCost(req));
  }

  /** The sections (folders) of the catalogue, with how many products are in each. */
  @Get('sections')
  async sectionList(@NestRequest() req: any) {
    return this.sections.list({ tenantId: req.tenantId, userId: req.userId });
  }
  @Post('sections')
  async addSection(@NestRequest() req: any, @Body() body: any) {
    return this.sections.create({ tenantId: req.tenantId, userId: req.userId }, body ?? {});
  }
  @Put('sections/:id')
  async changeSection(@NestRequest() req: any, @Param('id') id: string, @Body() body: any) {
    return this.sections.update({ tenantId: req.tenantId, userId: req.userId }, id, body ?? {});
  }
  @Delete('sections/:id')
  async removeSection(@NestRequest() req: any, @Param('id') id: string) {
    return this.sections.remove({ tenantId: req.tenantId, userId: req.userId }, id);
  }

  /** A product's photo. It is sent as the request body: PNG or JPEG, up to 2 MB. */
  @Get(':id/photo')
  async photo(@NestRequest() req: any, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    return sendFile(res, await this.photos.read({ tenantId: req.tenantId, userId: req.userId }, id), true);
  }
  @Put(':id/photo')
  async setPhoto(@Req() req: Request & { tenantId: string; userId: string }, @Param('id') id: string) {
    return this.photos.set({ tenantId: req.tenantId, userId: req.userId }, id, await readBody(req, MAX_PHOTO_BYTES));
  }
  @Delete(':id/photo')
  async clearPhoto(@NestRequest() req: any, @Param('id') id: string) {
    return this.photos.clear({ tenantId: req.tenantId, userId: req.userId }, id);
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
