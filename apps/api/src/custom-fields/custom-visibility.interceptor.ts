import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { mergeMap, type Observable } from 'rxjs';
import { CustomFieldsService } from './custom-fields.service.js';

/** Finds every `custom` object in a reply, however deep (a list of leads, a deal with its contact, an export). */
function collect(value: unknown, out: Record<string, unknown>[], depth: number, budget: { n: number }) {
  if (!value || typeof value !== 'object' || depth > 8 || budget.n-- <= 0) return;
  if (Array.isArray(value)) {
    for (const v of value) collect(v, out, depth + 1, budget);
    return;
  }
  const obj = value as Record<string, unknown>;
  for (const [k, v] of Object.entries(obj)) {
    if (k === 'custom' && v && typeof v === 'object' && !Array.isArray(v)) out.push(v as Record<string, unknown>);
    else collect(v, out, depth + 1, budget);
  }
}

/**
 * A custom field can be limited to chosen people (ADM-13). Hiding it in the form is not enough, since the value
 * would still arrive in the list, the export and the API reply, so every reply is cleaned here, in one place:
 * field codes are unique to a company, so the code alone says which field a value belongs to.
 */
@Injectable()
export class CustomVisibilityInterceptor implements NestInterceptor {
  constructor(private fields: CustomFieldsService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest();
    return next.handle().pipe(
      mergeMap(async (data: unknown) => {
        if (!req?.tenantId || !req?.userId || !data || typeof data !== 'object') return data;
        const boxes: Record<string, unknown>[] = [];
        collect(data, boxes, 0, { n: 200000 });
        if (!boxes.length) return data;
        const restricted = await this.fields.restricted(req.tenantId);
        for (const [code, allowed] of restricted) {
          if (allowed.has(req.userId)) continue;
          for (const box of boxes) delete box[code];
        }
        return data;
      })
    );
  }
}
