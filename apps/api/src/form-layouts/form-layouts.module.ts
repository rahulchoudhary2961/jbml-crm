import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { FormLayoutsController } from './form-layouts.controller.js';
import { FormLayoutsService } from './form-layouts.service.js';
import { NamedLayoutsService } from './named-layouts.service.js';

@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [FormLayoutsController],
  providers: [FormLayoutsService, NamedLayoutsService],
  exports: [FormLayoutsService],
})
export class FormLayoutsModule {}
