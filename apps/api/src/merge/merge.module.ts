import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { DuplicateScanService } from './duplicate-scan.service.js';
import { MergeController } from './merge.controller.js';
import { MergeService } from './merge.service.js';

@Module({ imports: [DatabaseModule, AuthModule], controllers: [MergeController], providers: [MergeService, DuplicateScanService] })
export class MergeModule {}
