import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthService } from './auth.service.js';
import { GUEST_ALLOWED } from './guest-allowed.js';

@Injectable()
export class AuthGuard implements CanActivate {
  private reflector = new Reflector();

  constructor(private auth: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const authHeader = request.headers.authorization;

    if (!authHeader) {
      throw new UnauthorizedException('Missing authorization header');
    }

    const [scheme, token] = authHeader.split(' ');
    if (scheme !== 'Bearer') {
      throw new UnauthorizedException('Invalid authorization scheme');
    }

    if (!token) {
      throw new UnauthorizedException('Missing token');
    }

    // Only a bad session is a 401. Anything else (a database timeout, say) stays a server error: the web app
    // signs the person out on a 401.
    const userId = await this.auth.validateSession(token);
    request.userId = userId;

    // Get the requested tenantId from header
    const requestedTenantId = request.headers['x-tenant-id'];
    if (!requestedTenantId) {
      throw new UnauthorizedException('Missing tenant ID');
    }

    // Validate that the user belongs to this tenant
    const role = await this.auth.roleIn(userId, requestedTenantId);
    if (!role) {
      throw new UnauthorizedException('User does not belong to this tenant');
    }
    // Guests of projects (COL-10) reach only the routes that say so. A 403, not a 401: they stay signed in.
    if (role === 'guest' && !this.reflector.get(GUEST_ALLOWED, context.getHandler())) {
      throw new ForbiddenException('Guests can only use the projects they were invited to');
    }

    request.tenantId = requestedTenantId;
    return true;
  }
}
