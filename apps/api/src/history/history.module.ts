import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { ChangeHistoryService } from './change-history.service.js';
import { HistoryController } from './history.controller.js';
import { HistoryService } from './history.service.js';

@Module({ imports: [DatabaseModule, AuthModule], controllers: [HistoryController], providers: [HistoryService, ChangeHistoryService], exports: [HistoryService] })
export class HistoryModule {}
