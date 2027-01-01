import { Body, Controller, Delete, Get, Param, Post, Put, UseGuards, Request as NestRequest } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { GuestAllowed } from '../auth/guest-allowed.js';
import { TeamService } from './team.service.js';

const ctx = (req: any) => ({ tenantId: req.tenantId as string, userId: req.userId as string });

@Controller()
@UseGuards(AuthGuard)
export class TeamController {
  constructor(private team: TeamService) {}

  /** The signed-in person, their company, role, other companies and seats. */
  @Get('me')
  @GuestAllowed()
  async me(@NestRequest() req: any) {
    return this.team.me(ctx(req));
  }

  @Put('me')
  @GuestAllowed()
  async updateMe(@NestRequest() req: any, @Body() body: { full_name?: string }) {
    return this.team.setMyName(ctx(req), body?.full_name);
  }

  @Get('company')
  async company(@NestRequest() req: any) {
    return this.team.companyProfile(ctx(req));
  }

  @Put('company')
  async updateCompany(@NestRequest() req: any, @Body() body: any) {
    return this.team.updateCompanyProfile(ctx(req), body);
  }

  @Get('team')
  async list(@NestRequest() req: any) {
    return this.team.list(ctx(req));
  }

  @Post('team/invites')
  async invite(@NestRequest() req: any, @Body() body: any) {
    return this.team.invite(ctx(req), body);
  }

  @Delete('team/invites/:id')
  async revoke(@NestRequest() req: any, @Param('id') id: string) {
    return this.team.revokeInvite(ctx(req), id);
  }

  @Put('team/members/:userId')
  async update(@NestRequest() req: any, @Param('userId') userId: string, @Body() body: any) {
    return this.team.updateMember(ctx(req), userId, body);
  }
}
