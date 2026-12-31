import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { RequestContextInterceptor } from './common/request-context.js';
import { createObserveModule } from '@nestjs/observe';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { DatabaseModule } from './database/database.module.js';
import { AuthModule } from './auth/auth.module.js';
import { LeadsModule } from './leads/leads.module.js';
import { WebFormsModule } from './web-forms/web-forms.module.js';
import { CrmListsModule } from './crm-lists/crm-lists.module.js';
import { CustomFieldsModule } from './custom-fields/custom-fields.module.js';
import { FormLayoutsModule } from './form-layouts/form-layouts.module.js';
import { RecycleBinModule } from './recycle-bin/recycle-bin.module.js';
import { ActivitiesModule } from './activities/activities.module.js';
import { ExportsModule } from './exports/exports.module.js';
import { ExceptionsModule } from './exceptions/exceptions.module.js';
import { HistoryModule } from './history/history.module.js';
import { ActivityLogModule } from './activity-log/activity-log.module.js';
import { DealsModule } from './deals/deals.module.js';
import { ContactsModule } from './contacts/contacts.module.js';
import { MergeModule } from './merge/merge.module.js';
import { ProductsModule } from './products/products.module.js';
import { RecordProductsModule } from './record-products/record-products.module.js';
import { InvoicesModule } from './invoices/invoices.module.js';
import { DashboardModule } from './dashboard/dashboard.module.js';
import { ReportsModule } from './reports/reports.module.js';
import { AssignmentRulesModule } from './assignment-rules/assignment-rules.module.js';
import { TasksModule } from './tasks/tasks.module.js';
import { TeamModule } from './team/team.module.js';
import { CollabModule } from './collab/collab.module.js';
import { AccessModule } from './access/access.module.js';
import { EmailTemplatesModule } from './email-templates/email-templates.module.js';
import { SavedViewsModule } from './views/saved-views.module.js';
import { RecurringDealsModule } from './recurring-deals/recurring-deals.module.js';
import { DocumentsModule } from './documents/documents.module.js';
import { RecordTypesModule } from './record-types/record-types.module.js';
import { AutomationModule } from './automation/automation.module.js';
import { CurrenciesModule } from './currencies/currencies.module.js';
import { ChannelsModule } from './channels/channels.module.js';
import { WorkflowsModule } from './workflows/workflows.module.js';

export const { ObserveModule, ObserveInstrument } = createObserveModule();

@Module({
  imports: [
    // Distributed tracing, auto-correlated logs, request/job metrics, error
    // telemetry, alarms, and more — out of the box. Sign up at https://observe.nestjs.com,
    // then run `npx @nestjs/observe link` to write your key pair into .env.
    ObserveModule.forRoot({
      appKey: process.env.OBSERVE_APP_KEY ?? 'YOUR_APP_KEY',
      appSecret: process.env.OBSERVE_APP_SECRET ?? 'YOUR_APP_SECRET',
      serviceId: 'api',
    }),
    DatabaseModule,
    AuthModule,
    LeadsModule,
    WebFormsModule,
    CrmListsModule,
    CustomFieldsModule,
    FormLayoutsModule,
    RecycleBinModule,
    ActivitiesModule,
    HistoryModule, ActivityLogModule,
    ExportsModule,
    ExceptionsModule,
    DealsModule,
    ContactsModule,
    MergeModule,
    ProductsModule,
    RecordProductsModule,
    InvoicesModule,
    DashboardModule,
    ReportsModule,
    AssignmentRulesModule,
    TasksModule,
    TeamModule,
    CollabModule,
    SavedViewsModule,
    AccessModule,
    EmailTemplatesModule,
    RecurringDealsModule,
    DocumentsModule,
    RecordTypesModule,
    AutomationModule,
    CurrenciesModule,
    ChannelsModule,
    WorkflowsModule,
  ],
  controllers: [AppController],
  providers: [AppService, { provide: APP_INTERCEPTOR, useClass: RequestContextInterceptor }],
})
export class AppModule {}
