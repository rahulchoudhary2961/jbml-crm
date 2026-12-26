import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { requireRight } from '../common/access.js';
import { UUID } from '../common/list-sql.js';
import { DatabaseService } from '../database/database.service.js';
import { imageType } from '../documents/raw-body.js';
import { FileStorage } from '../documents/storage.js';

type Ctx = { tenantId: string; userId?: string };
export const MAX_PHOTO_BYTES = 2 * 1024 * 1024;

/** A product's photo (CRM-09): PNG or JPEG up to 2 MB, told by its bytes and not its name. Its bytes are in FileStorage. */
@Injectable()
export class PhotosService {
  constructor(private db: DatabaseService, private storage: FileStorage) {}

  private async product(ctx: Ctx, id: string) {
    const p = UUID.test(String(id)) ? (await this.db.query(`SELECT id, photo_file_id FROM products WHERE id = $1`, [id], ctx)).rows[0] : null;
    if (!p) throw new NotFoundException('Product not found');
    return p as { id: string; photo_file_id: string | null };
  }

  async read(ctx: Ctx, id: string) {
    await requireRight(this.db, ctx, 'catalog_view', 'see the product catalogue');
    const p = await this.product(ctx, id);
    const f = p.photo_file_id ? await this.storage.get(ctx, p.photo_file_id) : null;
    if (!f) throw new NotFoundException('This product has no photo');
    return { data: f.data, contentType: f.contentType };
  }

  async set(ctx: Ctx, id: string, data: Buffer) {
    await requireRight(this.db, ctx, 'catalog_edit', 'edit products');
    const p = await this.product(ctx, id);
    if (data.length > MAX_PHOTO_BYTES) throw new BadRequestException('Keep the photo under 2 MB');
    const type = imageType(data);
    if (!type) throw new BadRequestException('Use a PNG or JPEG picture');
    const file = await this.storage.put(ctx, 'products', type, data);
    await this.db.query(`UPDATE products SET photo_file_id = $2, updated_at = now() WHERE id = $1`, [id, file.id], ctx);
    if (p.photo_file_id) await this.storage.delete(ctx, p.photo_file_id);
    return { has_photo: true };
  }

  async clear(ctx: Ctx, id: string) {
    await requireRight(this.db, ctx, 'catalog_edit', 'edit products');
    const p = await this.product(ctx, id);
    await this.db.query(`UPDATE products SET photo_file_id = NULL, updated_at = now() WHERE id = $1`, [id], ctx);
    if (p.photo_file_id) await this.storage.delete(ctx, p.photo_file_id);
    return { has_photo: false };
  }
}
