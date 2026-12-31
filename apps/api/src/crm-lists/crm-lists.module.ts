import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { CrmListsController } from './crm-lists.controller.js';
import { CrmSettingsController } from './crm-settings.controller.js';
import { DetailTemplatesController } from './detail-templates.controller.js';
import { OwnCompaniesController } from './own-companies.controller.js';
import { OwnCompaniesService } from './own-companies.service.js';
import { DetailTemplatesService } from './detail-templates.service.js';
import { CrmListsService } from './crm-lists.service.js';

@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [CrmListsController, CrmSettingsController, DetailTemplatesController, OwnCompaniesController],
  providers: [CrmListsService, DetailTemplatesService, OwnCompaniesService],
  exports: [CrmListsService],
})
export class CrmListsModule {}
