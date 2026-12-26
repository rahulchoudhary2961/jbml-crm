import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { TasksModule } from '../tasks/tasks.module.js';
import { NotificationsModule } from './notifications.module.js';
import { ChatService } from './chat.service.js';
import { SearchService } from './search.service.js';
import { CollabController } from './collab.controller.js';
import { ObserversController } from './observers.controller.js';

/** Messenger, notifications and search (COL-03, COL-12, COL-13, TSK-06). */
@Module({
  imports: [DatabaseModule, AuthModule, TasksModule, NotificationsModule],
  providers: [ChatService, SearchService],
  controllers: [CollabController, ObserversController],
})
export class CollabModule {}
