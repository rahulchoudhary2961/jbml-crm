import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { ItemsController, RecordTypesController } from './record-types.controller.js';
import { ItemsService } from './items.service.js';
import { RecordTypesService } from './record-types.service.js';

/** Custom record types (CRM-47). ItemsService is exported for the automation engine (CRM-44): get, create, updateFields, changeStage, changeOwner, remove. */
@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [RecordTypesController, ItemsController],
  providers: [RecordTypesService, ItemsService],
  exports: [RecordTypesService, ItemsService],
})
export class RecordTypesModule {}
