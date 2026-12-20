import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { LeadsService } from './leads.service.js';
import { LeadConversionService } from './lead-conversion.service.js';
import { LeadTasksService } from './lead-tasks.service.js';
import { TasksModule } from '../tasks/tasks.module.js';
import { LeadStagesService } from './lead-stages.service.js';
import { LeadStagesController } from './lead-stages.controller.js';
import { LeadsController } from './leads.controller.js';
import { LeadFormsController, PublicFormsController } from './lead-forms.controller.js';
import { InvoicesModule } from '../invoices/invoices.module.js';
import { AssignmentRulesModule } from '../assignment-rules/assignment-rules.module.js';
import { NotificationsModule } from '../collab/notifications.module.js';

@Module({
  imports: [DatabaseModule, AuthModule, InvoicesModule, AssignmentRulesModule, NotificationsModule, TasksModule],
  providers: [LeadsService, LeadConversionService, LeadStagesService, LeadTasksService],
  exports: [LeadsService],
  controllers: [LeadsController, LeadStagesController, LeadFormsController, PublicFormsController],
})
export class LeadsModule {}
