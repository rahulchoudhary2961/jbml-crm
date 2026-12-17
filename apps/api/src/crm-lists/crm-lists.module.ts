import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { CrmListsController } from './crm-lists.controller.js';
import { CrmSettingsController } from './crm-settings.controller.js';
import { CrmListsService } from './crm-lists.service.js';

@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [CrmListsController, CrmSettingsController],
  providers: [CrmListsService],
  exports: [CrmListsService],
})
export class CrmListsModule {}
