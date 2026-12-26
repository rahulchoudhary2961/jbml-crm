import { TasksModule } from '../tasks/tasks.module.js';
import { Module } from '@nestjs/common';
import { ContactsController } from './contacts.controller.js';
import { ContactsService } from './contacts.service.js';
import { CompaniesController } from './companies.controller.js';
import { CompaniesService } from './companies.service.js';
import { CompanyImportService } from './company-import.service.js';
import { DatabaseModule } from '../database/database.module.js';
import { AuthModule } from '../auth/auth.module.js';

@Module({
  imports: [TasksModule, DatabaseModule, AuthModule],
  controllers: [ContactsController, CompaniesController],
  providers: [ContactsService, CompaniesService, CompanyImportService],
  exports: [ContactsService, CompaniesService],
})
export class ContactsModule {}
