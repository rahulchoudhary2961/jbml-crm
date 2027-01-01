import { SetMetadata } from '@nestjs/common';

export const GUEST_ALLOWED = 'guest-allowed';

/**
 * Opens one route to guests of projects (COL-10). AuthGuard refuses a guest everywhere else, so a new route is closed to them until someone
 * decides otherwise. It goes on a single handler, never on a whole controller, and what the route gives must be limited by the database to the
 * guest's own projects.
 */
export const GuestAllowed = () => SetMetadata(GUEST_ALLOWED, true);
