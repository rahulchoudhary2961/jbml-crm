import { BadRequestException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service.js';
import { FileStorage } from '../documents/storage.js';
import { ActivitiesService, KIND_NAME, UUID } from './activities.service.js';

type Ctx = { tenantId: string; userId: string };

/** How many files one activity holds. How big each may be is the storage's own limit. */
export const MAX_FILES = 10;
const MAX_NAME = 200;

/**
 * A file's name as it is kept: without folders, control characters, or the marks that make letters run backwards ("exe.pdf" for a file that
 * ends in fdp.exe). Letters of every script stay as they are. A name that is too long is cut before its ending.
 */
export function cleanFileName(v: unknown): string {
  const name = (typeof v === 'string' ? v : '')
    .slice(-2000)
    .replace(/^.*[\\/]/s, '')
    .replace(/[\p{Cc}\p{Cs}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/gu, '')
    .trim();
  if (!/[^.\s]/.test(name)) throw new BadRequestException('The file needs a name');
  const letters = [...name];
  if (letters.length <= MAX_NAME) return name;
  const ending = /\.[^.\s]{1,10}$/u.exec(name)?.[0] ?? '';
  return letters.slice(0, MAX_NAME - [...ending].length).join('') + ending;
}

/** What the browser says the file is, when that is a proper type. */
const cleanType = (v: unknown) => (typeof v === 'string' && v.length <= 100 && /^[a-z0-9][\w.+-]*\/[a-z0-9][\w.+-]*$/i.test(v) ? v.toLowerCase() : 'application/octet-stream');

/**
 * Files on an activity (CRM-31). Whoever sees the activity can open them; adding and removing take the right to change it. The bytes are in
 * FileStorage, and the database removes them with the line here, so they also go when the activity or its record is deleted for good.
 */
@Injectable()
export class ActivityFilesService {
  constructor(
    private db: DatabaseService,
    private storage: FileStorage,
    private activities: ActivitiesService
  ) {}

  /** The activity, locked, for someone who may change it, with room for one more file. */
  private async withRoom(client: PoolClient, activityId: string) {
    const found = await this.activities.open(client, activityId);
    if (found.a.kind === 'incoming') throw new BadRequestException('An incoming item cannot hold files. Add them to a call, a meeting, a to-do or an email.');
    const n = (await client.query(`SELECT count(*)::int AS n FROM crm_activity_files WHERE activity_id = $1`, [activityId])).rows[0].n as number;
    if (n >= MAX_FILES) {
      throw new HttpException({ statusCode: 402, limit: true, message: `An activity can have at most ${MAX_FILES} files. Remove one to add another.` }, HttpStatus.PAYMENT_REQUIRED);
    }
    return found;
  }

  async add(ctx: Ctx, activityId: string, given: { name?: unknown; type?: unknown }, data: Buffer) {
    const name = cleanFileName(given.name);
    const contentType = cleanType(given.type);
    if (!data.length) throw new BadRequestException('That file is empty');
    // Asked before the bytes are kept, so a refusal leaves nothing behind, and again when the file is written down, since others may have added theirs in between.
    await this.db.transaction((client) => this.withRoom(client, activityId), ctx);
    const stored = await this.storage.put(ctx, 'activities', contentType, data);
    try {
      return await this.db.transaction(async (client) => {
        const { a, type, recordId } = await this.withRoom(client, activityId);
        const r = await client.query(
          `INSERT INTO crm_activity_files (tenant_id, activity_id, file_id, name, content_type, size_bytes, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING id, name, size_bytes AS size, content_type AS type, created_by AS added_by, created_at AS added_at`,
          [ctx.tenantId, activityId, stored.id, name, contentType, data.length, ctx.userId]
        );
        await this.activities.history(client, ctx, type, recordId, `Added a file to the ${KIND_NAME[a.kind]} "${a.subject}": ${name}`);
        return r.rows[0];
      }, ctx);
    } catch (err) {
      await this.storage.delete(ctx, stored.id).catch(() => undefined);
      throw err;
    }
  }

  /** The file itself, for anyone who can see the activity: row-level security answers that, so a file out of reach is "not there". */
  async read(ctx: Ctx, activityId: string, fileId: string) {
    const f = UUID.test(activityId) && UUID.test(fileId) ? (await this.db.query(`SELECT file_id, name, content_type FROM crm_activity_files WHERE id = $1 AND activity_id = $2`, [fileId, activityId], ctx)).rows[0] : null;
    const stored = f && (await this.storage.get(ctx, f.file_id));
    if (!stored) throw new NotFoundException('File not found. It may have been removed.');
    return { data: stored.data, contentType: f.content_type as string, filename: f.name as string };
  }

  async remove(ctx: Ctx, activityId: string, fileId: string) {
    return this.db.transaction(async (client) => {
      const { a, type, recordId } = await this.activities.open(client, activityId);
      const gone = UUID.test(fileId) ? (await client.query(`DELETE FROM crm_activity_files WHERE id = $1 AND activity_id = $2 RETURNING name`, [fileId, activityId])).rows[0] : null;
      if (!gone) throw new NotFoundException('File not found. It may have been removed already.');
      await this.activities.history(client, ctx, type, recordId, `Removed a file from the ${KIND_NAME[a.kind]} "${a.subject}": ${gone.name}`);
      return { deleted: true };
    }, ctx);
  }
}
