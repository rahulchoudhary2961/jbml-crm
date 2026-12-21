import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { DocumentSettingsService } from './document-settings.service.js';
import { DocumentsController, PublicDocumentsController } from './documents.controller.js';
import { DocumentsService } from './documents.service.js';
import { FileStorage, PostgresFileStorage } from './storage.js';

/** Documents from templates (CRM-40). Files go through FileStorage; swap its provider to move them out of Postgres. */
@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [DocumentsController, PublicDocumentsController],
  providers: [DocumentsService, DocumentSettingsService, { provide: FileStorage, useClass: PostgresFileStorage }],
  exports: [DocumentsService, FileStorage],
})
export class DocumentsModule {}
