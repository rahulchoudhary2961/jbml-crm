import { Body, Controller, Post, UnauthorizedException } from '@nestjs/common';
import { AuthService } from './auth.service.js';

@Controller('auth')
export class AuthController {
  constructor(private auth: AuthService) {}

  @Post('signup')
  async signUp(
    @Body() body: { email: string; password: string; tenantName: string }
  ) {
    return this.auth.signUp(body.email, body.password, body.tenantName);
  }

  @Post('signin')
  async signIn(@Body() body: { email: string; password: string }) {
    return this.auth.signIn(body.email, body.password);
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
}
