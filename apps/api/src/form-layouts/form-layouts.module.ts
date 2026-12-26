import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { FormLayoutsController } from './form-layouts.controller.js';
import { BoardFieldsController } from './board-fields.controller.js';
import { BoardFieldsService } from './board-fields.service.js';
import { CustomFieldsModule } from '../custom-fields/custom-fields.module.js';
import { FormLayoutsService } from './form-layouts.service.js';
import { NamedLayoutsService } from './named-layouts.service.js';

@Module({
  imports: [DatabaseModule, AuthModule, CustomFieldsModule],
  controllers: [FormLayoutsController, BoardFieldsController],
  providers: [FormLayoutsService, BoardFieldsService, NamedLayoutsService],
  exports: [FormLayoutsService],
})
export class FormLayoutsModule {}
