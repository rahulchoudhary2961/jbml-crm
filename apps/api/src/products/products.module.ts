import { Module } from '@nestjs/common';
import { ProductsController } from './products.controller.js';
import { ProductsService } from './products.service.js';
import { PhotosService } from './photos.service.js';
import { SectionsService } from './sections.service.js';
import { DocumentsModule } from '../documents/documents.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { AuthModule } from '../auth/auth.module.js';

@Module({
  imports: [DatabaseModule, AuthModule, DocumentsModule],
  controllers: [ProductsController],
  providers: [ProductsService, SectionsService, PhotosService],
})
export class ProductsModule {}
