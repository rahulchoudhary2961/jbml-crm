import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { AutomationModule } from '../automation/automation.module.js';
import { PgJobQueue } from '../automation/queue.js';
import { WorkflowsController } from './workflows.controller.js';
import { WorkflowsService } from './workflows.service.js';
import { WorkflowEngine } from './engine.js';

/**
 * Workflows (CRM-46): the sequential, multi-step designer built on top of phase 7's automation engine. WorkflowEngine
 * registers its own job kinds on AutomationModule's single worker (see WorkflowEngine's constructor and
 * AutomationEngine.register), so AutomationModule must be imported, not just its engine re-provided.
 */
@Module({
  imports: [DatabaseModule, AuthModule, AutomationModule],
  controllers: [WorkflowsController],
  providers: [PgJobQueue, WorkflowEngine, WorkflowsService],
})
export class WorkflowsModule {}
