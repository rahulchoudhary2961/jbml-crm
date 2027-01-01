import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Pool } from 'pg';
import { ActivitiesController } from '../src/activities/activities.controller.js';
import { ActivitiesService } from '../src/activities/activities.service.js';
import { ActivityFilesService, cleanFileName, MAX_FILES } from '../src/activities/activity-files.service.js';
import { AuthGuard } from '../src/auth/auth.guard.js';
import { AuthService } from '../src/auth/auth.service.js';
import { NotificationsService } from '../src/collab/notifications.service.js';
import { useBodyLimits } from '../src/common/body-limits.js';
import { requestWho } from '../src/common/request-context.js';
import { CustomFieldsService } from '../src/custom-fields/custom-fields.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { disposition } from '../src/documents/send-file.js';
import { MAX_FILE_BYTES, PostgresFileStorage } from '../src/documents/storage.js';
import { LeadConversionService } from '../src/leads/lead-conversion.service.js';
import { LeadStagesService } from '../src/leads/lead-stages.service.js';
import { LeadsService } from '../src/leads/leads.service.js';
import { RecycleBinService } from '../src/recycle-bin/recycle-bin.service.js';
import { TeamService } from '../src/team/team.service.js';

/**
 * Files on activities (CRM-31), on the real database with row-level security and CRM roles on.
 * Ann owns the company; Mia is a Sales manager; Raj and Sue are Employees (own records only).
 */
const appUrl = process.env.TEST_APP_URL ?? 'postgresql://crm_app:crm_app_password@localhost:5433/jbml_crm';
const adminUrl = process.env.TEST_ADMIN_URL ?? 'postgresql://postgres:postgres@localhost:5433/jbml_crm';

describe('Files on activities', () => {
  let admin: Pool;
  let db: DatabaseService;
  let storage: PostgresFileStorage;
  let act: ActivitiesService, files: ActivityFilesService;
  let leads: LeadsService, conversion: LeadConversionService, bin: RecycleBinService;
  let tenant: string, other: string, ann: string, mia: string, raj: string, sue: string, zed: string;
  let pipeline: string, stageA: string, itemType: string, itemStage: string;
  const stamp = Date.now();
  const as = <T>(userId: string, fn: () => Promise<T>, t = tenant) => requestWho.run({ tenantId: t, userId }, fn);
  const ctx = (userId: string, t = tenant) => ({ tenantId: t, userId });
  const one = async (sql: string, params: unknown[] = []) => (await admin.query(sql, params)).rows[0];

  const lead = async (owner: string, name = 'Files lead') => (await one(`INSERT INTO leads (tenant_id, name, status, owner_id) VALUES ($1, $2, 'new', $3) RETURNING id`, [tenant, name, owner])).id as string;
  const activity = async (userId: string, type: string, id: string, extra: Record<string, unknown> = {}) => (await as(userId, () => act.create(ctx(userId), { type, id, kind: 'call', ...extra }))).id as string;
  const add = (userId: string, activityId: string, name = 'Quote.pdf', data = Buffer.from('%PDF-1.7 hello'), type = 'application/pdf') => as(userId, () => files.add(ctx(userId), activityId, { name, type }, data));
  const read = (userId: string, activityId: string, fileId: string, t = tenant) => as(userId, () => files.read(ctx(userId, t), activityId, fileId), t);
  const remove = (userId: string, activityId: string, fileId: string) => as(userId, () => files.remove(ctx(userId), activityId, fileId));
  const listed = async (userId: string, type: string, id: string, activityId: string) => (await as(userId, () => act.list(ctx(userId), type, id))).activities.find((a) => a.id === activityId)?.files as { id: string; name: string }[];
  /** How many files of activities the company has stored, whoever may see them. */
  const kept = async (t = tenant) => (await one(`SELECT count(*)::int AS n FROM stored_files WHERE tenant_id = $1 AND key LIKE '%/activities/%'`, [t])).n as number;
  const bytesOf = async (fileId: string) => (await one(`SELECT file_id FROM crm_activity_files WHERE id = $1`, [fileId])).file_id as string;
  const exists = async (storedId: string) => (await one(`SELECT count(*)::int AS n FROM stored_files WHERE id = $1`, [storedId])).n === 1;

  beforeAll(async () => {
    process.env.DATABASE_URL = appUrl;
    // The connection must not be dropped when idle: a new one would not have app.system set.
    admin = new Pool({ connectionString: adminUrl, max: 1, idleTimeoutMillis: 0 });
    await admin.query(`SELECT set_config('app.system', 'on', false)`);
    [tenant, other] = (await admin.query(`INSERT INTO tenants (name) VALUES ('Files A'), ('Files B') RETURNING id`)).rows.map((r) => r.id);
    [ann, mia, raj, sue, zed] = (
      await admin.query(`INSERT INTO users (email, password_hash) VALUES ($1, 'x'), ($2, 'x'), ($3, 'x'), ($4, 'x'), ($5, 'x') RETURNING id`, ['ann', 'mia', 'raj', 'sue', 'zed'].map((n) => `${n}.files${stamp}@example.com`))
    ).rows.map((r) => r.id);
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $5, 'owner'), ($2, $5, 'member'), ($3, $5, 'member'), ($4, $5, 'member'), ($6, $7, 'owner')`, [ann, mia, raj, sue, tenant, zed, other]);
    await admin.query(`INSERT INTO crm_role_members (tenant_id, role_id, user_id) SELECT $1, id, $2 FROM crm_roles WHERE tenant_id = $1 AND name = 'Sales manager'`, [tenant, mia]);
    pipeline = (await one(`INSERT INTO pipelines (tenant_id, name, is_default) VALUES ($1, 'Sales', true) RETURNING id`, [tenant])).id;
    stageA = (await one(`INSERT INTO pipeline_stages (pipeline_id, name, position, win_probability, required_fields) VALUES ($1, 'New', 1, 10, '[]') RETURNING id`, [pipeline])).id;
    itemType = (await one(`INSERT INTO crm_record_types (tenant_id, name) VALUES ($1, 'Contracts') RETURNING id`, [tenant])).id;
    itemStage = (await one(`INSERT INTO crm_record_type_stages (tenant_id, record_type_id, name, position) VALUES ($1, $2, 'Draft', 1) RETURNING id`, [tenant, itemType])).id;

    db = new DatabaseService();
    await db.onModuleInit();
    const cf = new CustomFieldsService(db);
    storage = new PostgresFileStorage(db);
    act = new ActivitiesService(db, new NotificationsService(db));
    files = new ActivityFilesService(db, storage, act);
    leads = new LeadsService(db, { assignLead: vi.fn().mockResolvedValue({}), assignUnowned: vi.fn() } as any, { notify: vi.fn() } as any, new LeadStagesService(db), cf);
    conversion = new LeadConversionService(db, { notify: vi.fn() } as any, cf);
    bin = new RecycleBinService(db);
  });

  afterAll(async () => {
    await admin.query('DELETE FROM tenants WHERE id IN ($1, $2)', [tenant, other]);
    await admin.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[ann, mia, raj, sue, zed]]);
    await admin.end();
    await db.onModuleDestroy();
  });

  it('adds, lists, downloads and removes a file, and writes both on the timeline', async () => {
    const l = await lead(raj);
    const a = await activity(raj, 'lead', l, { subject: 'Send the quote' });
    expect(await listed(raj, 'lead', l, a)).toEqual([]);
    const data = Buffer.from([0, 255, 10, 13, 37, 80, 68, 70, 0, 1]);
    const f = await add(raj, a, 'Quote 24-12.pdf', data);
    expect(f).toMatchObject({ name: 'Quote 24-12.pdf', size: 10, type: 'application/pdf', added_by: raj });
    expect(await listed(raj, 'lead', l, a)).toEqual([expect.objectContaining({ id: f.id, name: 'Quote 24-12.pdf', size: 10, type: 'application/pdf', added_by: raj, added_at: expect.any(String) })]);
    // What comes back is what went in, byte for byte.
    const back = await read(raj, a, f.id);
    expect(back).toMatchObject({ contentType: 'application/pdf', filename: 'Quote 24-12.pdf' });
    expect(back.data.equals(data)).toBe(true);

    const stored = await bytesOf(f.id);
    expect(await remove(raj, a, f.id)).toEqual({ deleted: true });
    expect(await listed(raj, 'lead', l, a)).toEqual([]);
    expect(await exists(stored)).toBe(false);
    await expect(read(raj, a, f.id)).rejects.toThrow(/File not found/);
    await expect(remove(raj, a, f.id)).rejects.toThrow(/removed already/);
    const lines = (await admin.query(`SELECT body, user_id FROM lead_activities WHERE lead_id = $1 AND body LIKE '%a file%'`, [l])).rows;
    expect(lines).toHaveLength(2);
    expect(lines).toEqual(expect.arrayContaining([
      { body: 'Added a file to the call "Send the quote": Quote 24-12.pdf', user_id: raj },
      { body: 'Removed a file from the call "Send the quote": Quote 24-12.pdf', user_id: raj },
    ]));
  });

  it('takes files on a finished activity too, like the notes of a meeting that is over', async () => {
    const l = await lead(raj);
    const a = await activity(raj, 'lead', l, { kind: 'meeting', subject: 'Site visit', log: true });
    const f = await add(raj, a, 'minutes.txt', Buffer.from('We agreed.'), 'text/plain');
    expect((await listed(raj, 'lead', l, a)).map((x) => x.name)).toEqual(['minutes.txt']);
    expect((await read(raj, a, f.id)).data.toString()).toBe('We agreed.');
  });

  it('shows files to whoever sees the record, and lets only who may change it add or remove one', async () => {
    const l = await lead(raj);
    const a = await activity(raj, 'lead', l);
    const f = await add(raj, a);
    const stored = await bytesOf(f.id);
    const before = await kept();
    // Sue sees only her own records: for her there is no such activity and no such file.
    await expect(read(sue, a, f.id)).rejects.toThrow(/File not found/);
    await expect(add(sue, a)).rejects.toThrow(/Activity not found/);
    await expect(remove(sue, a, f.id)).rejects.toThrow(/Activity not found/);
    // The manager sees and changes everyone's.
    expect((await read(mia, a, f.id)).filename).toBe('Quote.pdf');

    // Someone who may look but not change downloads it, and is told why they cannot add or remove.
    const employee = (await one(`SELECT id FROM crm_roles WHERE tenant_id = $1 AND name = 'Employee'`, [tenant])).id;
    await admin.query(`UPDATE crm_role_permissions SET level = 'all' WHERE role_id = $1 AND entity = 'lead' AND action = 'read'`, [employee]);
    expect((await read(sue, a, f.id)).filename).toBe('Quote.pdf');
    await expect(add(sue, a)).rejects.toThrow(/can see this record but not change it/);
    await expect(remove(sue, a, f.id)).rejects.toThrow(/can see this record but not change it/);
    await admin.query(`UPDATE crm_role_permissions SET level = 'own' WHERE role_id = $1 AND entity = 'lead' AND action = 'read'`, [employee]);

    // Nothing was lost, and nothing refused was kept.
    expect(await exists(stored)).toBe(true);
    expect(await kept()).toBe(before);
  });

  it('keeps files inside their company and their own activity', async () => {
    const l = await lead(raj);
    const [a, b] = [await activity(raj, 'lead', l), await activity(raj, 'lead', l)];
    const f = await add(raj, a);
    // Zed owns another company, and knows both ids.
    await expect(read(zed, a, f.id, other)).rejects.toThrow(/File not found/);
    await expect(as(zed, () => files.add(ctx(zed, other), a, { name: 'x.txt' }, Buffer.from('x')), other)).rejects.toThrow(/Activity not found/);
    await expect(as(zed, () => files.remove(ctx(zed, other), a, f.id), other)).rejects.toThrow(/Activity not found/);
    expect((await db.query(`SELECT id FROM crm_activity_files`, [], ctx(zed, other))).rows).toEqual([]);
    expect(await kept(other)).toBe(0);
    // The file of one activity is not reached through another one, nor with an id that is no id.
    await expect(read(raj, b, f.id)).rejects.toThrow(/File not found/);
    await expect(remove(raj, b, f.id)).rejects.toThrow(/removed already/);
    await expect(read(raj, a, 'nonsense')).rejects.toThrow(/File not found/);
    await expect(read(raj, 'nonsense', f.id)).rejects.toThrow(/File not found/);
    await expect(remove(raj, a, 'nonsense')).rejects.toThrow(/removed already/);
    await expect(add(raj, 'nonsense')).rejects.toThrow(/Activity not found/);
    // The database refuses too, whatever the API does: a line for an activity out of reach, or for another company.
    const stored = await storage.put(ctx(sue), 'activities', 'text/plain', Buffer.from('sneaky'));
    const insert = (userId: string, t: string, rowTenant: string) =>
      as(userId, () => db.query(`INSERT INTO crm_activity_files (tenant_id, activity_id, file_id, name, content_type, size_bytes) VALUES ($1, $2, $3, 'x', 'text/plain', 6)`, [rowTenant, a, stored.id], ctx(userId, t)), t);
    await expect(insert(sue, tenant, tenant)).rejects.toThrow(/row-level security/);
    await expect(insert(zed, other, other)).rejects.toThrow(/row-level security/);
    await expect(insert(raj, tenant, other)).rejects.toThrow(/row-level security/);
    await storage.delete(ctx(sue), stored.id);
    expect((await listed(raj, 'lead', l, a)).map((x) => x.id)).toEqual([f.id]);
  });

  it('holds ten files, of 5 MB each at most, and keeps nothing of one it refuses', async () => {
    const l = await lead(raj);
    const a = await activity(raj, 'lead', l);
    const before = await kept();
    await expect(add(raj, a, 'big.zip', Buffer.alloc(MAX_FILE_BYTES + 1))).rejects.toThrow(/over 5 MB/);
    await expect(add(raj, a, 'empty.txt', Buffer.alloc(0))).rejects.toThrow(/empty/);
    await expect(add(raj, a, '   ')).rejects.toThrow(/needs a name/);
    await expect(as(raj, () => files.add(ctx(raj), a, {}, Buffer.from('x')))).rejects.toThrow(/needs a name/);
    expect(await kept()).toBe(before);

    expect((await add(raj, a, 'exactly 5 MB.zip', Buffer.alloc(MAX_FILE_BYTES, 7))).size).toBe(MAX_FILE_BYTES);
    for (let i = 2; i < MAX_FILES; i++) await add(raj, a, `${i}.txt`, Buffer.from(String(i)));
    // One place left and two files at the same moment: one gets it.
    const race = await Promise.allSettled([add(raj, a, 'left.txt'), add(mia, a, 'right.txt')]);
    expect(race.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    await expect(add(raj, a, 'one too many.txt')).rejects.toMatchObject({ status: 402, response: { limit: true, message: 'An activity can have at most 10 files. Remove one to add another.' } });
    const now = await listed(raj, 'lead', l, a);
    expect(now).toHaveLength(MAX_FILES);
    expect(await kept()).toBe(before + MAX_FILES);
    // Removing one makes room for another.
    await remove(raj, a, now[0].id);
    await add(raj, a, 'fits again.txt');
    expect(await kept()).toBe(before + MAX_FILES);
    // An activity without room says so before it takes the bytes, so nothing is stored even for a moment.
    const put = vi.spyOn(storage, 'put');
    await expect(add(raj, a, 'late.txt')).rejects.toMatchObject({ status: 402 });
    expect(put).not.toHaveBeenCalled();
    put.mockRestore();
  });

  it('keeps nothing when the activity goes away while its file is on the way', async () => {
    const l = await lead(raj);
    const a = await activity(raj, 'lead', l);
    const before = await kept();
    const real = storage.put.bind(storage);
    const put = vi.spyOn(storage, 'put').mockImplementationOnce(async (...args) => {
      const stored = await real(...args);
      await as(raj, () => act.remove(ctx(raj), a));
      return stored;
    });
    await expect(add(raj, a)).rejects.toThrow(/Activity not found/);
    put.mockRestore();
    expect(await kept()).toBe(before);
  });

  it('holds no files on an incoming item, which is dealt with and not edited', async () => {
    const l = await lead(raj);
    const incoming = (await one(`INSERT INTO crm_activities (tenant_id, lead_id, kind, incoming_kind, subject, responsible_id) VALUES ($1, $2, 'incoming', 'enquiry', 'New enquiry', $3) RETURNING id`, [tenant, l, raj])).id as string;
    await expect(add(raj, incoming)).rejects.toThrow(/incoming item cannot hold files/);
    expect(await listed(raj, 'lead', l, incoming)).toEqual([]);
  });

  it('keeps a readable name, whatever the browser sends', async () => {
    expect(cleanFileName('C:\\Users\\Raj\\Desktop\\Price list.xlsx')).toBe('Price list.xlsx');
    expect(cleanFileName('../../etc/passwd')).toBe('passwd');
    expect(cleanFileName('  कोटेशन (क्षमा).pdf ')).toBe('कोटेशन (क्षमा).pdf');
    // Line breaks would split a header; the mark that turns letters round makes "fdp.exe" read as "exe.pdf".
    expect(cleanFileName('a\r\nSet-Cookie: x=1\u0000.txt')).toBe('aSet-Cookie: x=1.txt');
    expect(cleanFileName('invoice\u202Efdp.exe')).toBe('invoicefdp.exe');
    // Too long: cut before the ending, and counted in letters, not in halves of one.
    const long = cleanFileName(`${'क'.repeat(300)}.pdf`);
    expect([...long]).toHaveLength(200);
    expect(long.endsWith('क.pdf')).toBe(true);
    expect([...cleanFileName('😀'.repeat(300))]).toHaveLength(200);
    for (const none of ['', '   ', '..', '/', 'C:\\folder\\', undefined, null, 5, ['a.pdf']]) expect(() => cleanFileName(none)).toThrow(/needs a name/);

    // An unknown or impossible type becomes "some bytes".
    const a = await activity(raj, 'lead', await lead(raj));
    for (const [given, stored] of [['text/plain', 'text/plain'], ['Image/JPEG', 'image/jpeg'], ['', 'application/octet-stream'], ['nonsense', 'application/octet-stream'], ['text/html\r\nX: 1', 'application/octet-stream'], [`a/${'b'.repeat(200)}`, 'application/octet-stream']]) {
      const f = await add(raj, a, 'x', Buffer.from('x'), given);
      expect(f.type).toBe(stored);
      await remove(raj, a, f.id);
    }
  });

  it('tells the browser the real name in a header that holds only safe letters', () => {
    // A plain name is written once, exactly as documents always were.
    expect(disposition('Invoice_for_Acme.pdf', true)).toBe('inline; filename="Invoice_for_Acme.pdf"');
    for (const name of ['कोटेशन (final) 100%.pdf', `O'Brien "quote"; x=1.pdf`, 'naïve*.txt', `half ${'😀'.slice(0, 1)}.txt`]) {
      const h = disposition(name);
      expect(h).toMatch(/^attachment; filename="[\w.-]+"; filename\*=UTF-8''[\w.%~!-]+$/);
      expect(decodeURIComponent(h.split("UTF-8''")[1])).toBe(name.replace(/\p{Cs}/gu, ''));
    }
  });

  it('hides files while the record is in the recycle bin, keeps their bytes, and drops them when it goes for good', async () => {
    const make: Record<string, () => Promise<string>> = {
      lead: () => lead(raj),
      deal: async () => (await one(`INSERT INTO deals (tenant_id, pipeline_id, stage_id, name, owner_id, status) VALUES ($1, $2, $3, 'Files deal', $4, 'open') RETURNING id`, [tenant, pipeline, stageA, raj])).id,
      contact: async () => (await one(`INSERT INTO contacts (tenant_id, first_name, owner_id) VALUES ($1, 'Cora', $2) RETURNING id`, [tenant, raj])).id,
      company: async () => (await one(`INSERT INTO companies (tenant_id, name, owner_id) VALUES ($1, 'Files Pvt Ltd', $2) RETURNING id`, [tenant, raj])).id,
      invoice: async () => (await one(`INSERT INTO invoices (tenant_id, invoice_type, invoice_number, financial_year, owner_id) VALUES ($1, 'quote', 'FILES-1', '2026-27', $2) RETURNING id`, [tenant, raj])).id,
      item: async () => (await one(`INSERT INTO crm_items (tenant_id, record_type_id, title, stage_id, owner_id) VALUES ($1, $2, 'Files contract', $3, $4) RETURNING id`, [tenant, itemType, itemStage, raj])).id,
    };
    const tables: Record<string, string> = { lead: 'leads', deal: 'deals', contact: 'contacts', company: 'companies', invoice: 'invoices', item: 'crm_items' };
    for (const [type, record] of Object.entries(make)) {
      const id = await record();
      const a = await activity(ann, type, id, { kind: 'todo', subject: `On a ${type}` });
      const f = await add(ann, a, `${type}.txt`, Buffer.from(type), 'text/plain');
      const stored = await bytesOf(f.id);
      await admin.query(`UPDATE ${tables[type]} SET deleted_at = now() WHERE id = $1`, [id]);
      await expect(read(ann, a, f.id), type).rejects.toThrow(/File not found/);
      await expect(add(ann, a), type).rejects.toThrow(/Activity not found/);
      expect(await exists(stored), `${type}: bytes in the bin`).toBe(true);
      await admin.query(`UPDATE ${tables[type]} SET deleted_at = NULL WHERE id = $1`, [id]);
      expect((await read(ann, a, f.id)).data.toString(), `${type}: restored`).toBe(type);
      // After 30 days the clean-up destroys the record.
      await admin.query(`UPDATE ${tables[type]} SET deleted_at = now() - interval '31 days' WHERE id = $1`, [id]);
      await bin.purgeExpired();
      expect(await one(`SELECT id FROM ${tables[type]} WHERE id = $1`, [id]), `${type}: record`).toBeUndefined();
      expect(await exists(stored), `${type}: bytes after the clean-up`).toBe(false);
    }
    // An admin emptying the bin by hand does the same, as the API's own database user.
    const l = await lead(raj);
    const f = await add(raj, await activity(raj, 'lead', l));
    const stored = await bytesOf(f.id);
    await admin.query(`UPDATE leads SET deleted_at = now() WHERE id = $1`, [l]);
    expect(await as(ann, () => bin.purge(ctx(ann), { items: [{ type: 'lead', id: l }] }))).toEqual({ removed: 1 });
    expect(await exists(stored)).toBe(false);
  });

  it('removes the bytes with the activity', async () => {
    const l = await lead(raj);
    const a = await activity(raj, 'lead', l);
    const stored = [await bytesOf((await add(raj, a, 'one.txt')).id), await bytesOf((await add(raj, a, 'two.txt')).id)];
    await as(raj, () => act.remove(ctx(raj), a));
    for (const s of stored) expect(await exists(s)).toBe(false);
  });

  it('stays on its activity when leads are merged, when a lead becomes a deal, and when the work changes hands', async () => {
    const [keep, dupe] = [await lead(raj, 'Files keeper'), await lead(raj, 'Files duplicate')];
    const onDupe = await activity(raj, 'lead', dupe, { subject: 'From the duplicate' });
    const done = await activity(raj, 'lead', dupe, { subject: 'Finished before', kind: 'email', log: true });
    const f1 = await add(raj, onDupe, 'drawing.dwg', Buffer.from('drawing'));
    const f2 = await add(raj, done, 'mail.eml', Buffer.from('mail'));
    await as(mia, () => leads.merge(ctx(mia), { keep_id: keep, merge_ids: [dupe] }));
    expect((await listed(raj, 'lead', keep, onDupe)).map((x) => x.name)).toEqual(['drawing.dwg']);
    expect((await read(raj, onDupe, f1.id)).data.toString()).toBe('drawing');

    // Open activities go to the deal with their files; finished ones stay on the lead with theirs.
    const dealId = (await as(raj, () => conversion.convertLead(ctx(raj), keep, { pipeline_id: pipeline }))).deal!.id as string;
    expect((await listed(raj, 'deal', dealId, onDupe)).map((x) => x.name)).toEqual(['drawing.dwg']);
    expect((await listed(raj, 'lead', keep, done)).map((x) => x.name)).toEqual(['mail.eml']);
    expect((await read(raj, onDupe, f1.id)).data.toString()).toBe('drawing');
    expect((await read(raj, done, f2.id)).data.toString()).toBe('mail');

    // Raj leaves and Sue takes over: the file still says who added it, and she can open and remove it.
    await expect(read(sue, onDupe, f1.id)).rejects.toThrow(/File not found/);
    await as(ann, () => new TeamService(db, {} as any).updateMember(ctx(ann), raj, { status: 'deactivated', reassign_to: sue }));
    expect(await listed(sue, 'deal', dealId, onDupe)).toEqual([expect.objectContaining({ name: 'drawing.dwg', added_by: raj })]);
    expect((await read(sue, onDupe, f1.id)).data.toString()).toBe('drawing');
    expect(await remove(sue, onDupe, f1.id)).toEqual({ deleted: true });
    await admin.query(`UPDATE memberships SET status = 'active' WHERE user_id = $1 AND tenant_id = $2`, [raj, tenant]);
  });

  it('leaves nothing behind when the company itself is deleted, or a person who added a file', async () => {
    const t = (await one(`INSERT INTO tenants (name) VALUES ('Files C') RETURNING id`)).id as string;
    const cal = (await one(`INSERT INTO users (email, password_hash) VALUES ($1, 'x') RETURNING id`, [`cal.files${stamp}@example.com`])).id as string;
    await admin.query(`INSERT INTO memberships (user_id, tenant_id, role) VALUES ($1, $3, 'owner'), ($2, $3, 'owner')`, [cal, zed, t]);
    const l = (await one(`INSERT INTO leads (tenant_id, name, owner_id) VALUES ($1, 'Lead of C', $2) RETURNING id`, [t, zed])).id;
    const a = (await as(zed, () => act.create(ctx(zed, t), { type: 'lead', id: l, kind: 'call' }), t)).id as string;
    const f = await as(cal, () => files.add(ctx(cal, t), a, { name: 'c.txt', type: 'text/plain' }, Buffer.from('c')), t);
    // The person's account goes; what they added stays with the company, without their name.
    await admin.query(`DELETE FROM lead_activities WHERE user_id = $1`, [cal]);
    await admin.query(`DELETE FROM users WHERE id = $1`, [cal]);
    expect((await as(zed, () => act.list(ctx(zed, t), 'lead', l), t)).activities[0].files).toEqual([expect.objectContaining({ name: 'c.txt', added_by: null })]);
    expect((await read(zed, a, f.id, t)).data.toString()).toBe('c');
    expect(await kept(t)).toBe(1);
    await admin.query(`DELETE FROM tenants WHERE id = $1`, [t]);
    expect(await kept(t)).toBe(0);
    expect((await one(`SELECT count(*)::int AS n FROM crm_activity_files WHERE tenant_id = $1`, [t])).n).toBe(0);
  });

  describe('over HTTP', () => {
    let app: NestExpressApplication, url: string, l: string, a: string;
    const signedIn = () => ({ Authorization: 'Bearer raj', 'X-Tenant-ID': tenant });
    const send = (body: Buffer | string, name: string, type = '') =>
      fetch(`${url}/crm-activities/${a}/files?${new URLSearchParams({ name, type })}`, { method: 'POST', headers: { ...signedIn(), 'Content-Type': 'application/octet-stream' }, body: body as BodyInit });

    beforeAll(async () => {
      // The real controller and guard; only the session look-up is stood in for.
      Reflect.defineMetadata('design:paramtypes', [ActivitiesService, ActivityFilesService], ActivitiesController);
      Reflect.defineMetadata('design:paramtypes', [AuthService], AuthGuard);
      class Root {}
      Module({
        controllers: [ActivitiesController],
        providers: [
          { provide: ActivitiesService, useValue: act },
          { provide: ActivityFilesService, useValue: files },
          { provide: AuthService, useValue: { validateSession: async (t: string) => ({ raj, zed })[t], roleIn: async (u: string, t: string) => ((u === raj ? tenant : other) === t ? 'member' : null) } },
        ],
      })(Root);
      app = await NestFactory.create<NestExpressApplication>(Root, { logger: false });
      useBodyLimits(app);
      await app.listen(0, '127.0.0.1');
      url = await app.getUrl();
      l = await lead(raj);
      a = await activity(raj, 'lead', l);
    });
    afterAll(() => app.close());

    it('takes the bytes as they are, a JSON file too, and gives them back as a download only', async () => {
      const page = '<script>alert(document.cookie)</script>';
      for (const [body, name, type] of [['{"a": 1}', 'data.json', 'application/json'], [page, 'कोटेशन.html', 'text/html']]) {
        const sent = await send(body, name, type);
        expect(sent.status).toBe(201);
        const f = (await sent.json()) as { id: string; name: string; type: string };
        expect(f).toMatchObject({ name, type, size: Buffer.byteLength(body) });
        const got = await fetch(`${url}/crm-activities/${a}/files/${f.id}`, { headers: signedIn() });
        expect(got.status).toBe(200);
        expect(await got.text()).toBe(body);
        // A page kept as a file can never run as a page: it is an attachment, and the browser may not guess otherwise.
        expect(got.headers.get('content-disposition')).toBe(disposition(name));
        expect(got.headers.get('content-disposition')).toMatch(/^attachment;/);
        expect(got.headers.get('x-content-type-options')).toBe('nosniff');
        expect(got.headers.get('cache-control')).toBe('private, no-store');
        expect(got.headers.get('content-type')).toContain(type);
        // And it opens for nobody who is not signed in, or is signed in elsewhere.
        expect((await fetch(`${url}/crm-activities/${a}/files/${f.id}`)).status).toBe(401);
        expect((await fetch(`${url}/crm-activities/${a}/files/${f.id}`, { headers: { Authorization: 'Bearer zed', 'X-Tenant-ID': other } })).status).toBe(404);
        expect((await fetch(`${url}/crm-activities/${a}/files/${f.id}`, { headers: { Authorization: 'Bearer zed', 'X-Tenant-ID': tenant } })).status).toBe(401);
        expect((await fetch(`${url}/crm-activities/${a}/files/${f.id}`, { method: 'DELETE', headers: signedIn() })).status).toBe(200);
      }
    });

    it('says what is wrong with a file it does not take', async () => {
      const answer = async (r: Response) => [r.status, ((await r.json()) as { message: string }).message];
      expect(await answer(await send(Buffer.alloc(MAX_FILE_BYTES + 1), 'big.zip'))).toEqual([413, 'That file is over 5 MB']);
      expect(await answer(await send('', 'empty.txt'))).toEqual([400, 'Choose a file first']);
      expect(await answer(await send('x', ''))).toEqual([400, 'The file needs a name']);
      expect((await send(Buffer.alloc(MAX_FILE_BYTES), 'just right.zip')).status).toBe(201);
      expect((await listed(raj, 'lead', l, a)).map((x) => x.name)).toEqual(['just right.zip']);
    });
  });
});
