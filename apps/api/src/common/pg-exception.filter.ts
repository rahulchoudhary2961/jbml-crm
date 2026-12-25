import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';

/**
 * Turns PostgreSQL errors caused by bad client input into 4xx responses
 * instead of a generic 500. Everything else falls through to Nest's default.
 */
const PG_STATUS: Record<string, { status: number; message: string }> = {
  '22P02': { status: HttpStatus.BAD_REQUEST, message: 'Invalid value (check IDs and numbers)' },
  '22003': { status: HttpStatus.BAD_REQUEST, message: 'Number out of range' },
  '22001': { status: HttpStatus.BAD_REQUEST, message: 'Value too long' },
  '22007': { status: HttpStatus.BAD_REQUEST, message: 'Invalid date' },
  '22008': { status: HttpStatus.BAD_REQUEST, message: 'Invalid date' },
  '23502': { status: HttpStatus.BAD_REQUEST, message: 'A required field is missing' },
  '23503': { status: HttpStatus.BAD_REQUEST, message: 'A linked record does not exist' },
  '23505': { status: HttpStatus.CONFLICT, message: 'This record already exists' },
  '23514': { status: HttpStatus.BAD_REQUEST, message: 'A value is not allowed' },
  // Row security refused the row: another company's, or one the person's roles do not reach.
  '42501': { status: HttpStatus.FORBIDDEN, message: 'Not allowed' },
};

/**
 * What our own guards in the database say ("Your role does not let you move …") is written for people, so it is passed on. PostgreSQL's
 * own refusals are not: they name tables and policies.
 */
export function guardMessage(e: unknown): string | null {
  const x = e as { code?: unknown; where?: unknown; message?: unknown };
  return x?.code === '42501' && typeof x.where === 'string' && /^PL\/pgSQL function crm_guard_\w+\(\) line \d+ at RAISE/.test(x.where) && typeof x.message === 'string' ? x.message : null;
}

@Catch()
export class PgExceptionFilter extends BaseExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('PgExceptionFilter');

  catch(exception: unknown, host: ArgumentsHost) {
    const code = (exception as { code?: unknown })?.code;
    if (
      !(exception instanceof HttpException) &&
      typeof code === 'string' &&
      PG_STATUS[code]
    ) {
      const { status, message: general } = PG_STATUS[code];
      const message = guardMessage(exception) ?? general;
      this.logger.warn(`${code}: ${(exception as Error).message}`);
      const res = host.switchToHttp().getResponse();
      res.status(status).json({ statusCode: status, message });
      return;
    }
    super.catch(exception, host);
  }
}
