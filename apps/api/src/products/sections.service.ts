import { BadRequestException, ConflictException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { requireRight } from '../common/access.js';
import { UUID } from '../common/list-sql.js';
import { DatabaseService } from '../database/database.service.js';

type Ctx = { tenantId: string; userId?: string };
type Q = { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> };
export type Section = { id: string; name: string; parent_id: string | null };
export const MAX_SECTIONS = 500;
/** How deep sections may go: a section, and four inside each other. */
export const MAX_DEPTH = 5;

export const allSections = async (q: Q): Promise<Section[]> => (await q.query(`SELECT id, name, parent_id FROM product_sections ORDER BY lower(name), id`)).rows as Section[];
/** A section and every section inside it. */
export function withInner(sections: Section[], id: string): string[] {
  const out = [id];
  for (let i = 0; i < out.length; i++) out.push(...sections.filter((s) => s.parent_id === out[i] && !out.includes(s.id)).map((s) => s.id));
  return out;
}
/** The names from the top down to a section, as a sheet writes them: "Sarees / Silk". */
export function pathOf(sections: Section[], id: string | null): string {
  const names: string[] = [];
  for (let at = sections.find((s) => s.id === id); at && names.length <= MAX_DEPTH; at = sections.find((s) => s.id === at!.parent_id)) names.unshift(at.name);
  return names.join(' / ');
}

/** Sections (folders) of the catalogue (CRM-09). Seen with the right to see the catalogue, changed with the right to edit products. */
@Injectable()
export class SectionsService {
  constructor(private db: DatabaseService) {}

  async list(ctx: Ctx) {
    await requireRight(this.db, ctx, 'catalog_view', 'see the product catalogue');
    const rows = (await this.db.query(
      `SELECT s.id, s.name, s.parent_id, (SELECT count(*)::int FROM products p WHERE p.section_id = s.id AND p.is_active) AS products FROM product_sections s ORDER BY lower(s.name), s.id`, [], ctx
    )).rows;
    const loose = (await this.db.query(`SELECT count(*)::int AS n FROM products WHERE is_active AND section_id IS NULL`, [], ctx)).rows[0].n as number;
    return { sections: rows, without_section: loose, max: MAX_SECTIONS };
  }

  private name(v: unknown): string {
    const n = typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '';
    if (!n) throw new BadRequestException('Give the section a name');
    if (n.length > 80) throw new BadRequestException('Section names are at most 80 characters');
    if (n.includes('/')) throw new BadRequestException('A section name cannot have a slash (/)');
    return n;
  }

  /** The section it goes into, checked: one of this company's, not inside itself, and not too deep. */
  private place(sections: Section[], raw: unknown, moving?: string): string | null {
    if (raw === null || raw === '' || raw === undefined) return null;
    if (typeof raw !== 'string' || !sections.some((s) => s.id === raw)) throw new BadRequestException('That section does not exist');
    if (moving && withInner(sections, moving).includes(raw)) throw new BadRequestException('A section cannot be moved into itself');
    let depth = 1;
    for (let at = sections.find((s) => s.id === raw); at; at = sections.find((s) => s.id === at!.parent_id)) depth++;
    const below = (id: string): number => 1 + Math.max(0, ...sections.filter((s) => s.parent_id === id).map((s) => below(s.id)));
    if (depth + (moving ? below(moving) - 1 : 0) > MAX_DEPTH) throw new BadRequestException(`Sections can be at most ${MAX_DEPTH} deep`);
    return raw;
  }

  private async change<T>(ctx: Ctx, fn: (client: Q, sections: Section[]) => Promise<T>): Promise<T> {
    await requireRight(this.db, ctx, 'catalog_edit', 'change the sections of the catalogue');
    return this.db.transaction(async (client) => {
      // One change at a time, so two moves together cannot put a section inside itself.
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('product_sections:' || $1))`, [ctx.tenantId]);
      return fn(client, await allSections(client));
    }, ctx).catch((err) => {
      if (err?.code === '23505') throw new ConflictException('There is already a section with this name there');
      throw err;
    });
  }

  async create(ctx: Ctx, body: { name?: unknown; parent_id?: unknown }) {
    const name = this.name(body?.name);
    return this.change(ctx, async (client, sections) => {
      if (sections.length >= MAX_SECTIONS) throw new HttpException({ statusCode: 402, limit: true, message: `A catalogue can have up to ${MAX_SECTIONS} sections` }, HttpStatus.PAYMENT_REQUIRED);
      const parent = this.place(sections, body?.parent_id);
      return (await client.query(`INSERT INTO product_sections (tenant_id, parent_id, name) VALUES ($1, $2, $3) RETURNING id, name, parent_id`, [ctx.tenantId, parent, name])).rows[0] as Section;
    });
  }

  /** Renames a section, or moves it with everything in it. */
  async update(ctx: Ctx, id: string, body: { name?: unknown; parent_id?: unknown }) {
    return this.change(ctx, async (client, sections) => {
      const cur = sections.find((s) => s.id === id);
      if (!cur) throw new NotFoundException('Section not found');
      const name = body?.name === undefined ? cur.name : this.name(body.name);
      const parent = body?.parent_id === undefined ? cur.parent_id : this.place(sections, body.parent_id, id);
      return (await client.query(`UPDATE product_sections SET name = $2, parent_id = $3, updated_at = now() WHERE id = $1 RETURNING id, name, parent_id`, [id, name, parent])).rows[0] as Section;
    });
  }

  /** Removes a section. Its products and the sections in it move one level up; none is deleted. */
  async remove(ctx: Ctx, id: string) {
    return this.change(ctx, async (client, sections) => {
      const cur = sections.find((s) => s.id === id);
      if (!cur) throw new NotFoundException('Section not found');
      const clash = sections.find((s) => s.parent_id === id && sections.some((o) => o.id !== id && o.parent_id === cur.parent_id && o.name.toLowerCase() === s.name.toLowerCase()));
      if (clash) throw new ConflictException(`“${clash.name}” would move up, where a section with this name already is. Rename one of them first.`);
      const moved = await client.query(`UPDATE products SET section_id = $2, updated_at = now() WHERE section_id = $1 RETURNING id`, [id, cur.parent_id]);
      // It gives up its name first, so that a section in it with the same name can take its place.
      await client.query(`UPDATE product_sections SET name = $2 WHERE id = $1`, [id, id]);
      await client.query(`UPDATE product_sections SET parent_id = $2, updated_at = now() WHERE parent_id = $1`, [id, cur.parent_id]);
      await client.query(`DELETE FROM product_sections WHERE id = $1`, [id]);
      return { deleted: true, products_moved: moved.rows.length };
    });
  }

  /** The section a product is put in: null, or one of the company's own. */
  static async check(q: Q, v: unknown): Promise<string | null> {
    if (v === null || v === '') return null;
    if (typeof v !== 'string' || !UUID.test(v) || !(await q.query(`SELECT 1 FROM product_sections WHERE id = $1`, [v])).rows.length) throw new BadRequestException('That section does not exist');
    return v;
  }
}
