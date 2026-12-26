import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { AutomationController } from './automation.controller.js';
import { AutomationService } from './automation.service.js';
import { AutomationChannelListener } from './channel-listener.js';
import { AutomationEngine, AutomationTimer } from './engine.js';
import { PgJobQueue } from './queue.js';
import { AutomationTestLogsService } from './test-logs.service.js';
import { TunnelsService } from './tunnels.service.js';
import { AutomationValuesService } from './values.service.js';

/**
 * Automation (CRM-44, CRM-45, CRM-36). AutomationEngine is exported so other modules can report events the database cannot see:
 * `engine.emit(ctx, 'lead', id, 'chat_message', { text })` from the website chat (CRM-14). AutomationChannelListener is exported
 * too, so ChannelsModule can register it under CHANNEL_EVENT_LISTENERS (CRM-13/14/15) without this module importing channels.
 */
@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [AutomationController],
  providers: [PgJobQueue, AutomationEngine, AutomationService, AutomationTimer, AutomationChannelListener, AutomationValuesService, AutomationTestLogsService, TunnelsService],
  exports: [AutomationEngine, AutomationChannelListener],
})
export class AutomationModule {}
