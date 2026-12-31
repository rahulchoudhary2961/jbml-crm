import type { IncomingMessage } from 'node:http';
import type { NestExpressApplication } from '@nestjs/platform-express';

const IMPORTS = /^\/(leads|contacts|companies|deals|products|invoices|tasks|departments|record-types\/[0-9a-f-]{36})\/import\/?(\?|$)/;
const isJson = (req: IncomingMessage) => /^application\/json\b/i.test(req.headers['content-type'] ?? '');

/**
 * How big a JSON request may be: 100 KB, the usual, and 10 MB for the import addresses, since a sheet of 5,000 rows (the most an import
 * takes) is far over the usual. Both are named here because Nest adds no reader of its own once one is there.
 */
export function useBodyLimits(app: NestExpressApplication): void {
  app.useBodyParser('json', { limit: '10mb', type: (req: IncomingMessage) => isJson(req) && IMPORTS.test(req.url ?? '') });
  app.useBodyParser('json', { limit: '100kb', type: (req: IncomingMessage) => isJson(req) && !IMPORTS.test(req.url ?? '') });
}
