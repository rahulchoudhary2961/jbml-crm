import { Body, Controller, Get, Headers, Param, Post, UnauthorizedException, Req } from '@nestjs/common';
import { AuthService } from './auth.service.js';
import { GuestInvitesService } from './guest-invites.service.js';
import { InvitesService } from './invites.service.js';

@Controller('auth')
export class AuthController {
  constructor(
    private auth: AuthService,
    private invites: InvitesService,
    private guests: GuestInvitesService
  ) {}

  @Post('signup')
  async signUp(
    @Body() body: { email: string; password: string; tenantName: string; fullName?: string }
  ) {
    return this.auth.signUp(body?.email, body?.password, body?.tenantName, body?.fullName);
  }

  @Post('signin')
  async signIn(@Body() body: { email: string; password: string }, @Req() req: any) {
    return this.auth.signIn(body?.email, body?.password, req.headers?.['x-forwarded-for'] ?? req.ip);
  }

  @Post('signout')
  async signOut(@Headers('authorization') authorization?: string) {
    const [scheme, token] = (authorization ?? '').split(' ');
    if (scheme === 'Bearer' && token) await this.auth.signOut(token);
    return { signedOut: true };
  }

  @Post('validate-token')
  async validateToken(@Body() body: { token: string }) {
    try {
      const userId = await this.auth.validateSession(body.token);
      return { valid: true, userId };
    } catch {
      throw new UnauthorizedException('Invalid token');
    }
  }

  /** Join page: who invited you, to which company (no sign-in needed). */
  @Get('invites/:token')
  async invite(@Param('token') token: string) {
    return this.invites.lookup(token);
  }

  @Post('invites/:token/accept')
  async accept(
    @Param('token') token: string,
    @Body() body: { password?: string; fullName?: string }
  ) {
    return this.invites.accept(token, body ?? {});
  }

  /** The same for a guest of a project (COL-10). */
  @Get('guest-invites/:token')
  async guestInvite(@Param('token') token: string) {
    return this.guests.lookup(token);
  }

  @Post('guest-invites/:token/accept')
  async acceptAsGuest(@Param('token') token: string, @Body() body: any) {
    return this.guests.accept(token, body ?? {});
  }
}
