import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { AuthGuard } from '../src/auth/auth.guard.js';
import type { AuthService } from '../src/auth/auth.service.js';

const context = (headers: Record<string, string>) =>
  ({ switchToHttp: () => ({ getRequest: () => ({ headers }) }) }) as unknown as ExecutionContext;
const guard = (service: Partial<AuthService>) => new AuthGuard(service as AuthService);
const signedIn = { authorization: 'Bearer t', 'x-tenant-id': 'tenant-a' };

describe('AuthGuard', () => {
  it('lets a member of the company through', async () => {
    const g = guard({ validateSession: async () => 'u1', getUserTenants: async () => ['tenant-a'] });
    await expect(g.canActivate(context(signedIn))).resolves.toBe(true);
  });

  it('refuses another company', async () => {
    const g = guard({ validateSession: async () => 'u1', getUserTenants: async () => ['tenant-b'] });
    await expect(g.canActivate(context(signedIn))).rejects.toBeInstanceOf(UnauthorizedException);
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
