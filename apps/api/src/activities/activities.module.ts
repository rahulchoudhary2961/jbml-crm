import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { NotificationsModule } from '../collab/notifications.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { DocumentsModule } from '../documents/documents.module.js';
import { ActivitiesController } from './activities.controller.js';
import { ActivitiesService, ActivityRemindersTimer } from './activities.service.js';
import { ActivityFilesService } from './activity-files.service.js';

@Module({
  // DocumentsModule for its FileStorage, where the files of activities are kept too.
  imports: [DatabaseModule, AuthModule, NotificationsModule, DocumentsModule],
  controllers: [ActivitiesController],
  providers: [ActivitiesService, ActivityFilesService, ActivityRemindersTimer],
  exports: [ActivitiesService],
})
export class ActivitiesModule {}
