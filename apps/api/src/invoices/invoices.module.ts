import { Module } from '@nestjs/common';
import { InvoicesController } from './invoices.controller.js';
import { InvoicesService } from './invoices.service.js';
import { DocumentImportService } from './document-import.service.js';
import { DocumentStagesController } from './document-stages.controller.js';
import { DocumentStagesService } from './document-stages.service.js';
import { DatabaseModule } from '../database/database.module.js';
import { AuthModule } from '../auth/auth.module.js';

@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [InvoicesController, DocumentStagesController],
  providers: [InvoicesService, DocumentImportService, DocumentStagesService],
  exports: [InvoicesService, DocumentStagesService],
})
export class InvoicesModule {}
