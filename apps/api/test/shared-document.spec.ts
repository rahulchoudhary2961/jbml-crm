import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Pool } from 'pg';
import { requestWho } from '../src/common/request-context.js';
import { DatabaseService } from '../src/database/database.service.js';
import { DocumentSettingsService } from '../src/documents/document-settings.service.js';
import { PublicDocumentsController } from '../src/documents/documents.controller.js';
import { DocumentsService } from '../src/documents/documents.service.js';
import { publicDocumentLink } from '../src/documents/public-link.js';
import { PostgresFileStorage } from '../src/documents/storage.js';

/** The page of a shared document (CRM-40): what anyone with the link gets, and what nobody gets. */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';
const PDF = Buffer.from('%PDF-1.7 a small one');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');

describe('The page of a shared document', () => {
  let admin: Pool;
  let db: DatabaseService;
  let storage: PostgresFileStorage;
  let docs: DocumentsService, settings: DocumentSettingsService;
  let tenant: string, other: string, ann: string, zed: string, pipeline: string, stage: string;
  const stamp = Date.now();
  let made = 0;
  const as = <T>(userId: string, fn: () => Promise<T>, t = tenant) => requestWho.run({ tenantId: t, userId }, fn);
  const ctx = (userId: string, t = tenant) => ({ tenantId: t, userId });
  const one = async (sql: string, params: unknown[] = []) => (await admin.query(sql, params)).rows[0];

  /** A saved document on a new deal or quote, with its link on. */
  const shared = async (kind: 'deal' | 'quote' = 'quote', name = 'Quotation QT-7') => {
    const record =
      kind === 'deal'
        ? await one(`INSERT INTO deals (tenant_id, pipeline_id, stage_id, name, owner_id, status) VALUES ($1, $2, $3, 'Secret deal of Mr Shah', $4, 'open') RETURNING id`, [tenant, pipeline, stage, ann])
        : await one(`INSERT INTO invoices (tenant_id, invoice_type, invoice_number, financial_year, owner_id) VALUES ($1, 'quote', $3, '2026-27', $2) RETURNING id`, [tenant, ann, `SHARED-${++made}`]);
    const pdf = await storage.put(ctx(ann), 'documents', 'application/pdf', PDF);
    const id = (
      await one(
        `INSERT INTO documents (tenant_id, ${kind === 'deal' ? 'deal_id' : 'invoice_id'}, name, template_key, template_name, content, snapshot, pdf_file_id, created_by)
         VALUES ($1, $2, $3, 'builtin:quotation', 'Quotation', 'For Mr Shah', '{"billTo": {"name": "Mr Shah"}}', $4, $5) RETURNING id`,
        [tenant, record.id, name, pdf.id, ann]
      )
    ).id as string;
    const token = (await as(ann, () => docs.setLink(ctx(ann), id, true))).link_token as string;
    return { id, token, record: record.id as string, table: kind === 'deal' ? 'deals' : 'invoices', pdf: pdf.id };
  };
  /** The three things the page asks for, as "ok" or the reason. */
  const answers = async (token: string) => {
    const say = (p: Promise<unknown>) => p.then(() => 'ok', (e: Error & { status?: number }) => `${e.status} ${e.message}`);
    return [await say(docs.publicPage(token)), await say(docs.publicLogo(token)), await say(docs.publicPdf(token)), await say(docs.publicPdf(token, true))];
  };
  const GONE = ['404 This document is not available', '404 There is no logo', '404 This document is not available', '404 This document is not available'];

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    admin = new Pool({ connectionString: adminUrl, max: 1, idleTimeoutMillis: 0 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await admin.query(`INSERT INTO tenants (name, gstin, phone) VALUES ('Shared Tools Pvt Ltd', '27AAPFU0939F1ZV', '9800000001'), ('Other Co', null, null) RETURNING id`)).rows.map((r) => r.id);
    [ann, zed] = (await admin.query(`INSERT INTO users (email, password_hash, full_name) VALUES ($1, 'x', 'Ann'), ($2, 'x', 'Zed') RETURNING id`, ['ann', 'zed'].map((n) => `${n}.shared${stamp}@example.com`))).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $2, 'owner'), ($3, $4, 'owner')`, [ann, tenant, zed, other]);
    pipeline = (await one(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant])).id;
    stage = (await one(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]') RETURNING id`, [pipeline])).id;
    db = new DatabaseService();
    await db.onModuleInit();
    storage = new PostgresFileStorage(db);
    docs = new DocumentsService(db, storage);
    settings = new DocumentSettingsService(db, storage);
  });
  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await admin.query('DELETE FROM users WHERE id IN ($1, $2)', [ann, zed]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it("shows the document's name and the company's name and logo, and nothing else", async () => {
    const d = await shared('deal', 'Proposal 7');
    // Another company's logo is not ours.
    await as(zed, () => settings.setAsset(ctx(zed, other), 'logo', PNG), other);
    expect(await docs.publicPage(d.token)).toEqual({ name: 'Proposal 7', company: 'Shared Tools Pvt Ltd', has_logo: false });
    await expect(docs.publicLogo(d.token)).rejects.toThrow(/no logo/);
    await as(ann, () => settings.setAsset(ctx(ann), 'logo', PNG));
    await as(ann, () => settings.setAsset(ctx(ann), 'stamp', PNG));
    expect(await docs.publicPage(d.token)).toEqual({ name: 'Proposal 7', company: 'Shared Tools Pvt Ltd', has_logo: true });
    const logo = await docs.publicLogo(d.token);
    expect(logo.contentType).toBe('image/png');
    expect(logo.data.equals(PNG)).toBe(true);
    expect(Object.keys(logo).sort()).toEqual(['contentType', 'data']);
    // A quote's document says no more: not the customer, the record, its number, nor who made it.
    expect(Object.keys(await docs.publicPage((await shared('quote')).token)).sort()).toEqual(['company', 'has_logo', 'name']);
  });

  it('gives one and the same answer for a link that is off, wrong or in the recycle bin, on the page as for the PDF', async () => {
    await as(ann, () => settings.setAsset(ctx(ann), 'logo', PNG));
    for (const kind of ['deal', 'quote'] as const) {
      const d = await shared(kind);
      const works = ['ok', 'ok', 'ok', 'ok'];
      expect(await answers(d.token), `${kind}: on`).toEqual(works);
      await admin.query(`UPDATE ${d.table} SET deleted_at = now() WHERE id = $1`, [d.record]);
      expect(await answers(d.token), `${kind}: in the bin`).toEqual(GONE);
      await admin.query(`UPDATE ${d.table} SET deleted_at = NULL WHERE id = $1`, [d.record]);
      expect(await answers(d.token), `${kind}: restored`).toEqual(works);
      await as(ann, () => docs.setLink(ctx(ann), d.id, false));
      expect(await answers(d.token), `${kind}: off`).toEqual(GONE);
      // On again is a new link; the old one stays dead.
      const again = (await as(ann, () => docs.setLink(ctx(ann), d.id, true))).link_token as string;
      expect(await answers(d.token), `${kind}: the old link`).toEqual(GONE);
      expect(await answers(again), `${kind}: the new link`).toEqual(works);
      await as(ann, () => docs.remove(ctx(ann), d.id));
      expect(await answers(again), `${kind}: deleted`).toEqual(GONE);
    }
    const d = await shared();
    for (const t of ['', 'short', `${d.token.slice(0, -1)}${d.token.endsWith('A') ? 'B' : 'A'}`, d.token.toUpperCase(), "x' OR '1'='1", '../../etc/passwd', 'A'.repeat(65)]) expect(await answers(t), t).toEqual(GONE);
    // A document whose PDF is gone has nothing to show, so there is no page either.
    await admin.query(`UPDATE documents SET pdf_file_id = NULL WHERE id = $1`, [d.id]);
    expect(await answers(d.token)).toEqual(GONE);
  });

  it('counts a visit to the page as one view, with everything the page asks for, and an older link as before', async () => {
    const d = await shared('deal');
    const views = async () => (await one(`SELECT count(*)::int AS n FROM crm_jobs WHERE tenant_id = $1 AND payload->>'event' = 'document_viewed' AND payload->>'record_id' = $2`, [tenant, d.record])).n as number;
    await admin.query(`INSERT INTO automation_rules (tenant_id, entity, pipeline_id, stage, kind, type, name) VALUES ($1, 'deal', $2, $3, 'trigger', 'document_viewed', 'Opened')`, [tenant, pipeline, stage]);
    await docs.publicPage(d.token);
    await docs.publicLogo(d.token).catch(() => undefined);
    await docs.publicPdf(d.token, true);
    await docs.publicPdf(d.token, true);
    expect(await views()).toBe(1);
    await docs.publicPdf(d.token);
    expect(await views()).toBe(2);
    // A link that does not work is no view.
    await docs.publicPage('A'.repeat(32)).catch(() => undefined);
    await as(ann, () => docs.setLink(ctx(ann), d.id, false));
    await docs.publicPage(d.token).catch(() => undefined);
    expect(await views()).toBe(2);
    await admin.query('DELETE FROM automation_rules WHERE tenant_id = $1', [tenant]);
  });

  describe('the address in messages', () => {
    const before = { WEB_URL: process.env.WEB_URL, CORS_ORIGIN: process.env.CORS_ORIGIN };
    afterEach(() => {
      for (const [k, v] of Object.entries(before)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });
    it('is the page, in full, where people open the app', () => {
      delete process.env.WEB_URL;
      delete process.env.CORS_ORIGIN;
      expect(publicDocumentLink('tok')).toBe('http://localhost:3000/d/tok');
      process.env.CORS_ORIGIN = 'https://crm.example.com';
      expect(publicDocumentLink('tok')).toBe('https://crm.example.com/d/tok');
      process.env.WEB_URL = 'https://app.example.com/';
      expect(publicDocumentLink('tok')).toBe('https://app.example.com/d/tok');
    });
  });

  describe('over HTTP, without signing in', () => {
    let app: NestExpressApplication, url: string;
    const get = (path: string, from: string) => fetch(`${url}/public/documents/${path}`, { headers: { 'X-Forwarded-For': from }, redirect: 'manual' });

    beforeAll(async () => {
      Reflect.defineMetadata('design:paramtypes', [DocumentsService], PublicDocumentsController);
      class Root {}
      Module({ controllers: [PublicDocumentsController], providers: [{ provide: DocumentsService, useValue: docs }] })(Root);
      app = await NestFactory.create<NestExpressApplication>(Root, { logger: false });
      await app.listen(0, '127.0.0.1');
      url = await app.getUrl();
    });
    afterAll(() => app.close());

    it('still opens the PDF itself from a link made before there was a page', async () => {
      const d = await shared('quote', 'Quotation for Acme 7');
      const r = await get(d.token, '10.0.0.1');
      expect(r.status).toBe(200);
      expect(Buffer.from(await r.arrayBuffer()).equals(PDF)).toBe(true);
      const header = (h: string) => r.headers.get(h);
      expect(header('content-type')).toBe('application/pdf');
      expect(header('content-disposition')).toBe('inline; filename="Quotation_for_Acme_7.pdf"');
      expect(header('cache-control')).toBe('private, no-store');
      expect(header('x-content-type-options')).toBe('nosniff');
      expect(header('referrer-policy')).toBe('no-referrer');
      expect(header('x-robots-tag')).toBe('noindex, nofollow');
    });

    it('gives the page its details, the logo, the PDF to show and the PDF to download', async () => {
      await as(ann, () => settings.setAsset(ctx(ann), 'logo', PNG));
      const d = await shared('quote', 'कोटेशन 7');
      const page = await get(`${d.token}/page`, '10.0.0.2');
      expect([page.status, await page.json()]).toEqual([200, { name: 'कोटेशन 7', company: 'Shared Tools Pvt Ltd', has_logo: true }]);
      expect(page.headers.get('cache-control')).toBe('private, no-store');
      expect(page.headers.get('x-robots-tag')).toBe('noindex, nofollow');
      const logo = await get(`${d.token}/logo`, '10.0.0.2');
      expect([logo.status, logo.headers.get('content-type'), logo.headers.get('content-disposition')]).toEqual([200, 'image/png', null]);
      const shown = await get(`${d.token}?page=1`, '10.0.0.2');
      expect(shown.headers.get('content-disposition')).toMatch(/^inline;/);
      const saved = await get(`${d.token}?page=1&download=1`, '10.0.0.2');
      expect(saved.headers.get('content-disposition')).toBe(`attachment; filename="_7.pdf"; filename*=UTF-8''${encodeURIComponent('कोटेशन_7.pdf')}`);
      expect(Buffer.from(await saved.arrayBuffer()).equals(PDF)).toBe(true);
      // Turned off while somebody still has the page open: its buttons lead back to the page, which then says so. Everything else is "not found".
      await as(ann, () => docs.setLink(ctx(ann), d.id, false));
      for (const path of [`${d.token}/page`, `${d.token}/logo`, d.token]) expect((await get(path, '10.0.0.2')).status, path).toBe(404);
      for (const path of [`${d.token}?page=1`, `${d.token}?page=1&download=1`]) {
        const r = await get(path, '10.0.0.2');
        expect([r.status, r.headers.get('location'), await r.text()], path).toEqual([302, `/d/${d.token}`, '']);
      }
    });

    it('slows down whoever asks too much, without closing the page for them', async () => {
      const d = await shared();
      const from = '10.0.0.3';
      const codes: number[] = [];
      for (let i = 0; i < 31; i++) codes.push((await get(i % 2 ? d.token : 'A'.repeat(32), from)).status);
      // Wrong tokens count too: 30 in all, then no more, right or wrong.
      expect(codes.slice(0, 4)).toEqual([404, 200, 404, 200]);
      expect(codes[30]).toBe(429);
      expect((await get(`${d.token}/page`, from)).status).toBe(200);
      expect((await get(`${d.token}?page=1`, from)).status).toBe(200);
      expect((await get(d.token, '10.0.0.4')).status).toBe(200);
      for (let i = 0; i < 59; i++) await get(`${'A'.repeat(32)}/page`, from);
      expect((await get(`${d.token}/page`, from)).status).toBe(429);
    });
  });
});
