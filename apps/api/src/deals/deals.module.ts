import { TasksModule } from '../tasks/tasks.module.js';
import { Module } from '@nestjs/common';
import { NotificationsModule } from '../collab/notifications.module.js';
import { DealsController } from './deals.controller.js';
import { DealsService } from './deals.service.js';
import { DealImportService } from './deal-import.service.js';
import { DatabaseModule } from '../database/database.module.js';
import { AuthModule } from '../auth/auth.module.js';

@Module({
  imports: [TasksModule, DatabaseModule, AuthModule, NotificationsModule],
  controllers: [DealsController],
  providers: [DealsService, DealImportService],
  exports: [DealsService],
})
export class DealsModule {}
