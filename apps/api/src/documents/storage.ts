import { BadRequestException, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service.js';

/** The most one stored file may hold. */
export const MAX_FILE_BYTES = 5 * 1024 * 1024;

export type StoredFile = { id: string; key: string; contentType: string; size: number; data: Buffer };
type Ctx = { tenantId: string; userId?: string };

/**
 * Where file bytes live. Keys are tenant-scoped ("<tenant id>/<purpose>/<random>"): every method takes the company and refuses
 * a key that does not start with it. The default keeps bytes in Postgres (stored_files); an S3 version only has to implement this.
 */
export abstract class FileStorage {
  abstract put(ctx: Ctx, purpose: string, contentType: string, data: Buffer): Promise<{ id: string; key: string }>;
  abstract get(ctx: Ctx, id: string): Promise<StoredFile | null>;
  abstract delete(ctx: Ctx, id: string): Promise<void>;
}

/** A second copy of a stored file, in the caller's transaction: every file is removed together with the one thing that holds it. */
export async function copyStoredFile(client: PoolClient, tenantId: string, id: string, purpose: string): Promise<string> {
  const r = await client.query(
    `INSERT INTO stored_files (tenant_id, key, content_type, size_bytes, data) SELECT tenant_id, $3, content_type, size_bytes, data FROM stored_files WHERE id = $1 AND tenant_id = $2 RETURNING id`,
    [id, tenantId, `${tenantId}/${purpose}/${randomUUID()}`]
  );
  if (!r.rows.length) throw new BadRequestException('One of the files is not there any more');
  return r.rows[0].id as string;
}

@Injectable()
export class PostgresFileStorage extends FileStorage {
  constructor(private db: DatabaseService) {
    super();
  }

  async put(ctx: Ctx, purpose: string, contentType: string, data: Buffer) {
    if (!/^[a-z0-9_-]{1,40}$/.test(purpose)) throw new BadRequestException('Not a valid file purpose');
    if (data.length > MAX_FILE_BYTES) throw new BadRequestException('That file is over 5 MB');
    const key = `${ctx.tenantId}/${purpose}/${randomUUID()}`;
    const r = await this.db.query(
      `INSERT INTO stored_files (tenant_id, key, content_type, size_bytes, data) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [ctx.tenantId, key, contentType.slice(0, 100), data.length, data],
      ctx
    );
    return { id: r.rows[0].id as string, key };
  }

  async get(ctx: Ctx, id: string) {
    const r = await this.db.query(`SELECT id, key, content_type, size_bytes, data FROM stored_files WHERE id = $1 AND tenant_id = $2`, [id, ctx.tenantId], ctx);
    const f = r.rows[0];
    if (!f || !String(f.key).startsWith(`${ctx.tenantId}/`)) return null;
    return { id: f.id as string, key: f.key as string, contentType: f.content_type as string, size: f.size_bytes as number, data: f.data as Buffer };
  }

  async delete(ctx: Ctx, id: string) {
    await this.db.query(`DELETE FROM stored_files WHERE id = $1 AND tenant_id = $2`, [id, ctx.tenantId], ctx);
  }
}
