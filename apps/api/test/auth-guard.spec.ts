import { ExecutionContext, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { AuthGuard } from '../src/auth/auth.guard.js';
import { GuestAllowed } from '../src/auth/guest-allowed.js';
import type { AuthService } from '../src/auth/auth.service.js';

class Routes {
  closed() {}
  @GuestAllowed()
  open() {}
}
const context = (headers: Record<string, string>, handler: 'open' | 'closed' = 'closed') =>
  ({ switchToHttp: () => ({ getRequest: () => ({ headers }) }), getHandler: () => Routes.prototype[handler] }) as unknown as ExecutionContext;
const guard = (service: Partial<AuthService>) => new AuthGuard(service as AuthService);
const signedIn = { authorization: 'Bearer t', 'x-tenant-id': 'tenant-a' };

describe('AuthGuard', () => {
  it('lets a member of the company through', async () => {
    const g = guard({ validateSession: async () => 'u1', roleIn: async () => 'member' });
    await expect(g.canActivate(context(signedIn))).resolves.toBe(true);
  });

  it('refuses another company', async () => {
    const g = guard({ validateSession: async () => 'u1', roleIn: async () => null });
    await expect(g.canActivate(context(signedIn))).rejects.toBeInstanceOf(UnauthorizedException);
  });

  // 403 and not 401: a guest who opens a closed page must not be signed out.
  it('lets a guest in only where a route says so', async () => {
    const g = guard({ validateSession: async () => 'u1', roleIn: async () => 'guest' });
    await expect(g.canActivate(context(signedIn, 'open'))).resolves.toBe(true);
    await expect(g.canActivate(context(signedIn))).rejects.toBeInstanceOf(ForbiddenException);
  });

  // A 401 signs the person out in the web app, so a database failure must not look like one.
  it('does not turn a database failure into a 401', async () => {
    const failure = new Error('timeout exceeded when trying to connect');
    const g = guard({
      validateSession: async () => {
        throw failure;
      },
    });
    await expect(g.canActivate(context(signedIn))).rejects.toBe(failure);
  });
});
