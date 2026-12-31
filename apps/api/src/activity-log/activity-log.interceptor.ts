import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import { from, mergeMap, type Observable } from 'rxjs';
import { entryFor } from './rules.js';
import { ActivityLogService } from './activity-log.service.js';

/** Writes a successful request to the activity log before its answer leaves (ADM-10). */
@Injectable()
export class ActivityLogInterceptor implements NestInterceptor {
  private log = new Logger('ActivityLog');

  constructor(private activity: ActivityLogService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest();
    return next.handle().pipe(
      mergeMap((result) =>
        from(
          (async () => {
            try {
              // The guards have put the company and the person on the request; a public route has neither.
              const entry = req.tenantId && req.userId && req.route?.path
                ? entryFor({ method: req.method, route: req.route.path, params: req.params ?? {}, query: req.query ?? {}, body: req.body })
                : null;
              if (entry) await this.activity.add({ tenantId: req.tenantId, userId: req.userId }, entry, req.headers?.['x-forwarded-for'] ?? req.ip);
            } catch (err) {
              // The work is done: a log that cannot be written must not turn it into an error.
              this.log.error(`Could not write to the activity log: ${err instanceof Error ? err.message : err}`);
            }
            return result;
          })()
        )
      )
    );
  }
}
