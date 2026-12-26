import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { FunnelsService } from './funnels.service.js';
import { OutboxReportMailer, ReportMailer } from './mailer.js';
import { ReportsController } from './reports.controller.js';
import { ReportsService } from './reports.service.js';
import { SalesPlanService } from './sales-plan.service.js';
import { ReportSchedulesTimer, SchedulesService } from './schedules.service.js';

@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [ReportsController],
  // Bind ReportMailer to a real email provider here when one is chosen (phase 9).
  providers: [FunnelsService, ReportsService, SalesPlanService, SchedulesService, ReportSchedulesTimer, { provide: ReportMailer, useClass: OutboxReportMailer }],
})
export class ReportsModule {}
