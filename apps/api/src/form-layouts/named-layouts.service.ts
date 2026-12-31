import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { FormLayoutsService, type Layout, type LayoutEntity } from './form-layouts.service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_NAMED_LAYOUTS = 50;
type Who = { tenantId: string; userId: string };
type Client = { query: (s: string, p?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }> };

/**
 * Named form layouts for chosen employees (ADM-13): made, named, handed out, renamed and deleted by people with the "layout" right (the
 * controller and the database both ask), and picked by the people they are given to.
 */
@Injectable()
export class NamedLayoutsService {
  constructor(private db: DatabaseService, private layouts: FormLayoutsService) {}

  private name(raw: unknown): string {
    const name = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : '';
    if (!name || name.length > 60) throw new BadRequestException('Give the layout a name of up to 60 characters');
    return name;
  }

  /** People of this company, checked by name of the list: a foreign key alone would accept anyone's id. */
  private async people(client: Client, raw: unknown): Promise<string[]> {
    if (!Array.isArray(raw) || raw.some((x) => typeof x !== 'string' || !UUID.test(x))) throw new BadRequestException('Choose people from the list');
    const ids = [...new Set(raw as string[])];
    const known = (await client.query(`SELECT id FROM tenant_members() WHERE id = ANY($1::uuid[])`, [ids])).rows;
    if (known.length !== ids.length) throw new BadRequestException('Choose people from the list');
    return ids;
  }

  private async departments(client: Client, raw: unknown): Promise<string[]> {
    if (!Array.isArray(raw) || raw.some((x) => typeof x !== 'string' || !UUID.test(x))) throw new BadRequestException('Choose departments from the list');
    const ids = [...new Set(raw as string[])];
    if ((await client.query(`SELECT id FROM departments WHERE id = ANY($1::uuid[])`, [ids])).rows.length !== ids.length) throw new BadRequestException('Choose departments from the list');
    return ids;
  }

  private async setDepartments(client: Client, ctx: Who, id: string, departments: string[]) {
    await client.query(`DELETE FROM crm_named_layout_departments WHERE layout_id = $1 AND NOT (department_id = ANY($2::uuid[]))`, [id, departments]);
    await client.query(`INSERT INTO crm_named_layout_departments (layout_id, tenant_id, department_id) SELECT $1, $2, d FROM unnest($3::uuid[]) d ON CONFLICT DO NOTHING`, [id, ctx.tenantId, departments]);
  }

  private async row(client: Client, id: string) {
    const r = UUID.test(String(id)) ? (await client.query(`SELECT id, entity, pipeline_id, name, layout, for_everyone FROM crm_named_layouts WHERE id = $1`, [id])).rows[0] : null;
    if (!r) throw new NotFoundException('That layout does not exist any more');
    return r as { id: string; entity: LayoutEntity; pipeline_id: string | null; name: string; layout: Layout | null; for_everyone: boolean };
  }

  /** A required custom field must be on the form for everyone who can fill it, or nobody could save a record. */
  private async cleanLayout(ctx: Who, entity: LayoutEntity, raw: unknown): Promise<Layout> {
    const layout = await this.layouts.clean(ctx.tenantId, entity, raw);
    const must = (await this.db.query(`SELECT code, label FROM custom_fields WHERE entity = $1 AND '*' = ANY(required_stages)`, [entity], ctx)).rows as { code: string; label: string }[];
    const gone = must.find((f) => layout.hidden.includes(f.code));
    if (gone) throw new BadRequestException(`The ${gone.label} field cannot be hidden: it must be filled on every record`);
    return layout;
  }

  async list(ctx: Who, entityRaw: unknown) {
    const entity = this.layouts.entity(entityRaw);
    const rows = (
      await this.db.query(
        `SELECT l.id, l.name, l.pipeline_id, l.for_everyone,
                COALESCE((SELECT array_agg(p.user_id ORDER BY p.user_id) FROM crm_named_layout_people p WHERE p.layout_id = l.id), '{}') AS user_ids,
                COALESCE((SELECT array_agg(g.department_id ORDER BY g.department_id) FROM crm_named_layout_departments g WHERE g.layout_id = l.id), '{}') AS department_ids
           FROM crm_named_layouts l WHERE l.entity = $1 ORDER BY l.name, l.id`,
        [entity], ctx)
    ).rows;
    return { layouts: rows, max: MAX_NAMED_LAYOUTS };
  }

  /** One layout for the editor. */
  async one(ctx: Who, id: string) {
    const l = await this.row({ query: (s, p) => this.db.query(s, p ?? [], ctx) }, id);
    const standard = await this.layouts.get(ctx, l.entity, l.pipeline_id ?? undefined, 'standard');
    return { layout: l.layout, source: 'named' as const, name: l.name, allow_personal: standard.allow_personal, fields: standard.fields };
  }

  /** A new layout starts as a copy of the standard one, so nothing disappears before someone takes it off. */
  async create(ctx: Who, body: { entity?: unknown; pipeline_id?: unknown; name?: unknown; user_ids?: unknown; department_ids?: unknown; for_everyone?: unknown }) {
    const entity = this.layouts.entity(body?.entity);
    if (entity.startsWith('boxes:')) throw new BadRequestException('Named layouts are for the fields of a form');
    const pipelineId = this.layouts.pipeline(entity, body?.pipeline_id);
    const name = this.name(body?.name);
    const standard = await this.layouts.get(ctx, entity, pipelineId ?? undefined, 'standard');
    const id = await this.write(ctx, async (client) => {
      if (pipelineId && !(await client.query(`SELECT 1 FROM pipelines WHERE id = $1`, [pipelineId])).rows.length) throw new BadRequestException('That pipeline does not exist');
      if ((await client.query(`SELECT count(*)::int AS n FROM crm_named_layouts`)).rows[0].n >= MAX_NAMED_LAYOUTS) throw new BadRequestException(`You can have at most ${MAX_NAMED_LAYOUTS} named layouts. Delete one to add another.`);
      const people = body?.user_ids === undefined ? [] : await this.people(client, body.user_ids);
      const row = (await client.query(
        `INSERT INTO crm_named_layouts (tenant_id, entity, pipeline_id, name, layout, for_everyone, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [ctx.tenantId, entity, pipelineId, name, standard.layout ? JSON.stringify(standard.layout) : null, body?.for_everyone === true, ctx.userId])).rows[0];
      await this.setPeople(client, ctx, row.id, people);
      if (body?.department_ids !== undefined) await this.setDepartments(client, ctx, row.id, await this.departments(client, body.department_ids));
      return row.id as string;
    });
    return { id, ...(await this.list(ctx, entity)) };
  }

  /** Renames a layout, changes who has it, or its fields: only what is sent changes. */
  async update(ctx: Who, id: string, body: { name?: unknown; user_ids?: unknown; department_ids?: unknown; for_everyone?: unknown; layout?: unknown }) {
    const l = await this.row({ query: (s, p) => this.db.query(s, p ?? [], ctx) }, id);
    const name = body?.name === undefined ? null : this.name(body.name);
    if (body?.for_everyone !== undefined && typeof body.for_everyone !== 'boolean') throw new BadRequestException('Choose yes or no');
    const layout = body?.layout === undefined ? null : await this.cleanLayout(ctx, l.entity, body.layout);
    await this.write(ctx, async (client) => {
      await client.query(`UPDATE crm_named_layouts SET name = COALESCE($2, name), for_everyone = COALESCE($3, for_everyone), layout = COALESCE($4::jsonb, layout), updated_at = now() WHERE id = $1`, [
        id, name, (body?.for_everyone as boolean | undefined) ?? null, layout ? JSON.stringify(layout) : null]);
      if (body?.user_ids !== undefined) await this.setPeople(client, ctx, id, await this.people(client, body.user_ids));
      if (body?.department_ids !== undefined) await this.setDepartments(client, ctx, id, await this.departments(client, body.department_ids));
    });
    return this.list(ctx, l.entity);
  }

  /** Deletes a layout. The people who had it are back on what they would see without it. */
  async remove(ctx: Who, id: string) {
    const l = await this.row({ query: (s, p) => this.db.query(s, p ?? [], ctx) }, id);
    await this.write(ctx, (client) => client.query(`DELETE FROM crm_named_layouts WHERE id = $1`, [id]));
    return this.list(ctx, l.entity);
  }

  /** The person's switch: 'standard', 'personal' (their own), or the id of a layout they were given. */
  async choose(ctx: Who, body: { entity?: unknown; pipeline_id?: unknown; choice?: unknown }) {
    const entity = this.layouts.entity(body?.entity);
    const pipelineId = this.layouts.pipeline(entity, body?.pipeline_id);
    const now = await this.layouts.get(ctx, entity, pipelineId ?? undefined);
    const choice = String(body?.choice ?? '');
    if (!now.options.some((o) => o.id === choice)) throw new ForbiddenException('That layout is not one you can use. Reload the page and try again.');
    await this.layouts.setChoice(ctx, entity, pipelineId, choice);
    return this.layouts.get(ctx, entity, pipelineId ?? undefined);
  }

  private async setPeople(client: Client, ctx: Who, id: string, people: string[]) {
    await client.query(`DELETE FROM crm_named_layout_people WHERE layout_id = $1 AND NOT (user_id = ANY($2::uuid[]))`, [id, people]);
    await client.query(`INSERT INTO crm_named_layout_people (layout_id, tenant_id, user_id) SELECT $1, $2, u FROM unnest($3::uuid[]) u ON CONFLICT DO NOTHING`, [id, ctx.tenantId, people]);
  }

  private write<T>(ctx: Who, fn: (client: Client) => Promise<T>): Promise<T> {
    return this.db.transaction((client) => fn(client as unknown as Client), ctx).catch((e) => {
      if (e?.code === '23505') throw new ConflictException('There is already a layout with this name here');
      if (e?.code === '23503') throw new BadRequestException('That record type or pipeline does not exist');
      throw e;
    });
  }
}
