import { Module } from '@nestjs/common';
import { RecordProductsController } from './record-products.controller.js';
import { RecordProductsService } from './record-products.service.js';
import { DatabaseModule } from '../database/database.module.js';
import { AuthModule } from '../auth/auth.module.js';

@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [RecordProductsController],
  providers: [RecordProductsService],
})
export class RecordProductsModule {}
