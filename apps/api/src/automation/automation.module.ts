import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { AutomationController } from './automation.controller.js';
import { AutomationService } from './automation.service.js';
import { AutomationEngine, AutomationTimer } from './engine.js';
import { PgJobQueue } from './queue.js';

/**
 * Automation (CRM-44, CRM-45, CRM-36). AutomationEngine is exported so other modules can report events the database cannot see:
 * `engine.emit(ctx, 'lead', id, 'chat_message', { text })` from the website chat (CRM-14).
 */
@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [AutomationController],
  providers: [PgJobQueue, AutomationEngine, AutomationService, AutomationTimer],
  exports: [AutomationEngine],
})
export class AutomationModule {}
