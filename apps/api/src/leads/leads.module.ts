import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { LeadsService } from './leads.service.js';
import { LeadConversionService } from './lead-conversion.service.js';
import { LeadsController } from './leads.controller.js';
import { InvoicesModule } from '../invoices/invoices.module.js';

@Module({
  imports: [DatabaseModule, AuthModule, InvoicesModule],
  providers: [LeadsService, LeadConversionService],
  controllers: [LeadsController],
})
export class LeadsModule {}
