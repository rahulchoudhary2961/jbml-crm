import { RecordTasksService } from './record-tasks.service.js';
import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { NotificationsModule } from '../collab/notifications.module.js';
import { TasksService } from './tasks.service.js';
import { ProjectsService } from './projects.service.js';
import { PeopleService } from './people.service.js';
import { PeopleController, ProjectsController, TasksController } from './tasks.controller.js';

/** Tasks and projects (TSK-01 to TSK-05). */
@Module({
  imports: [DatabaseModule, AuthModule, NotificationsModule],
  providers: [TasksService, ProjectsService, PeopleService, RecordTasksService],
  controllers: [PeopleController, TasksController, ProjectsController],
  exports: [TasksService, PeopleService, RecordTasksService],
})
export class TasksModule {}
