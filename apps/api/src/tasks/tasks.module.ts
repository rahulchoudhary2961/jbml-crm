import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { NotificationsModule } from '../collab/notifications.module.js';
import { CustomFieldsService } from '../custom-fields/custom-fields.service.js';
import { DatabaseModule } from '../database/database.module.js';
import { FileStorage, PostgresFileStorage } from '../documents/storage.js';
import { OutboxReportMailer, ReportMailer } from '../reports/mailer.js';
import { DepartmentsService } from './departments.service.js';
import { FlowsService } from './flows.service.js';
import { PeopleService } from './people.service.js';
import { PlannerService } from './planner.service.js';
import { PlanningService } from './planning.service.js';
import { ProjectChatsService } from './project-chats.service.js';
import { ProjectContentController } from './project-content.controller.js';
import { ProjectContentService } from './project-content.service.js';
import { ProjectGuestsService } from './project-guests.service.js';
import { ProjectsService } from './projects.service.js';
import { RecordTasksService } from './record-tasks.service.js';
import { TaskChatService } from './task-chat.service.js';
import { TaskIoService } from './task-io.service.js';
import { TaskReportsService } from './task-reports.service.js';
import { TaskRolesService } from './task-roles.service.js';
import { TaskRulesService } from './task-rules.service.js';
import { TaskTemplatesService } from './task-templates.service.js';
import { TaskTimerService } from './task-timer.service.js';
import { TaskWorkService } from './task-work.service.js';
import { DepartmentsController, FlowsController, PeopleController, ProjectGuestsController, ProjectsController, TaskReportsController, TaskBoardController, TaskChatsController, TaskRolesController, TaskRulesController, TasksController, TaskSettingsController, TaskTemplatesController } from './tasks.controller.js';
import { TasksService } from './tasks.service.js';

/** Tasks and projects (TSK-01 to TSK-21), with departments in their small form (ADM-07). */
@Module({
  imports: [DatabaseModule, AuthModule, NotificationsModule],
  providers: [
    TasksService, ProjectsService, ProjectChatsService, ProjectContentService, ProjectGuestsService, PeopleService, RecordTasksService, TaskWorkService, TaskTemplatesService, TaskTimerService, PlannerService, TaskChatService, PlanningService, TaskReportsService, TaskRolesService, TaskRulesService, FlowsService, DepartmentsService, TaskIoService,
    CustomFieldsService, { provide: ReportMailer, useClass: OutboxReportMailer }, { provide: FileStorage, useClass: PostgresFileStorage },
  ],
  controllers: [PeopleController, TasksController, TaskBoardController, TaskChatsController, TaskTemplatesController, TaskRolesController, TaskRulesController, TaskReportsController, FlowsController, DepartmentsController, TaskSettingsController, ProjectGuestsController, ProjectsController, ProjectContentController],
  exports: [TasksService, PeopleService, RecordTasksService],
})
export class TasksModule {}
