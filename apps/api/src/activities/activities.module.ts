import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { NotificationsModule } from '../collab/notifications.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { ActivitiesController } from './activities.controller.js';
import { ActivitiesService, ActivityRemindersTimer } from './activities.service.js';

@Module({
  imports: [DatabaseModule, AuthModule, NotificationsModule],
  controllers: [ActivitiesController],
  providers: [ActivitiesService, ActivityRemindersTimer],
  exports: [ActivitiesService],
})
export class ActivitiesModule {}
