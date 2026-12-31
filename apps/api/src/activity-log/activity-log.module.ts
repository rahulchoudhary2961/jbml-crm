import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { ActivityLogController } from './activity-log.controller.js';
import { ActivityLogInterceptor } from './activity-log.interceptor.js';
import { ActivityLogService } from './activity-log.service.js';

@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [ActivityLogController],
  providers: [ActivityLogService, { provide: APP_INTERCEPTOR, useClass: ActivityLogInterceptor }],
})
export class ActivityLogModule {}
