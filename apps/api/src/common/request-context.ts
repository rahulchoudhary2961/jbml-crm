import { AsyncLocalStorage } from 'node:async_hooks';
import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';

/** The signed-in person behind the request being handled, so every database call can run as them (ADM-05). */
export type RequestWho = { tenantId: string; userId: string };
export const requestWho = new AsyncLocalStorage<RequestWho>();

/**
 * What led to the work being done now, while an automation rule or a workflow is acting: `by` is the one acting, `chain` holds every
 * rule and workflow whose doing led here in one go, itself included. The database writes both on the events its changes cause, so the
 * engines never start a rule or a workflow again by its own doing. Unset for what people do.
 */
export type Cause = { chain: string[]; by: string | null };
export const causedBy = new AsyncLocalStorage<Cause>();
/** After a wait this long (or a person's decision) things no longer happen in one go: "copy this deal every month" is meant to go on. */
export const CHAIN_BREAK_MS = 60_000;

/**
 * Many services pass only the company to the database. Rather than trust every one of them to pass the person as
 * well, the person is remembered for the whole request here, and the database layer fills them in. Row-level
 * security then applies the person's role to every query, including ones written before roles existed.
 */
@Injectable()
export class RequestContextInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest();
    if (!req?.tenantId || !req?.userId) return next.handle();
    const who: RequestWho = { tenantId: req.tenantId, userId: req.userId };
    return new Observable((subscriber) => requestWho.run(who, () => next.handle().subscribe(subscriber)));
  }
}
