import { AsyncLocalStorage } from 'node:async_hooks';
import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';

/** The signed-in person behind the request being handled, so every database call can run as them (ADM-05). */
export type RequestWho = { tenantId: string; userId: string };
export const requestWho = new AsyncLocalStorage<RequestWho>();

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
