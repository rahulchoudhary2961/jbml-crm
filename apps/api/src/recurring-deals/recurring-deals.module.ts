import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { RecurringDealsController } from './recurring-deals.controller.js';
import { RecurringDealsService, RecurringDealsTimer } from './recurring-deals.service.js';

@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [RecurringDealsController],
  providers: [RecurringDealsService, RecurringDealsTimer],
  exports: [RecurringDealsService],
})
export class RecurringDealsModule {}
