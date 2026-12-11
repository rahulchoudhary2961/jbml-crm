import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { TeamService } from './team.service.js';
import { TeamController } from './team.controller.js';

/** Team, invites and seats (ADM-01, ADM-03, ADM-04). */
@Module({
  imports: [DatabaseModule, AuthModule],
  providers: [TeamService],
  controllers: [TeamController],
})
export class TeamModule {}
