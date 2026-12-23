import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { AuthService } from './auth.service.js';

@Injectable()
export class AuthGuard implements CanActivate {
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
    const userTenants = await this.auth.getUserTenants(userId);
    if (!userTenants.includes(requestedTenantId)) {
      throw new UnauthorizedException('User does not belong to this tenant');
    }

    request.tenantId = requestedTenantId;
    return true;
  }
}
