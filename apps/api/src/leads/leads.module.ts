import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { LeadsService } from './leads.service.js';
import { LeadsController } from './leads.controller.js';

@Module({
  imports: [DatabaseModule, AuthModule],
  providers: [LeadsService],
  controllers: [LeadsController],
})
export class LeadsModule {}
