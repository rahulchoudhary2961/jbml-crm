import { randomUUID } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { withCompanyWide } from './access.js';
import { cleanPoints, emailNorms, phoneNorms, type Point } from './contact-points.js';
import { parseGstin } from './gst.js';
import { cell, cut, listCell } from './sheet.js';

type Ctx = { tenantId: string; userId: string };
type Company = { id: string; name: string; gstin: string | null; state: string | null; seen: boolean; owner: string | null; isNew?: boolean };
type Person = { id: string; name: string; company_id: string | null; seen: boolean; owner: string | null };

const bad = (m: string) => new BadRequestException(m);
/** Names are the same whatever their case and spacing. */
export const same = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();

/** Everybody and every company the sheet may mean, read once; new ones are remembered so that ten deals of one new client make one contact. */
export async function sheetClients(client: PoolClient, rows: Record<string, unknown>[]) {
  const text = (key: string) => [...new Set(rows.map((r) => same(cell(r?.[key]))).filter(Boolean))];
  const points = (r: Record<string, unknown>, strict: boolean) => ({ phones: cleanPoints(listCell(r?.phone).slice(0, 10), 'phone', strict), emails: cleanPoints(listCell(r?.email).slice(0, 10), 'email', strict) });
  const keysOf = (p: { phones: Point[]; emails: Point[] }) => [...phoneNorms(p.phones).map((k) => `p:${k}`), ...emailNorms(p.emails).map((k) => `e:${k}`)];
  const all = rows.map((r) => { try { return keysOf(points(r, false)); } catch { return []; } }).flat();
  const [phones, emails] = [all.filter((k) => k.startsWith('p:')).map((k) => k.slice(2)), all.filter((k) => k.startsWith('e:')).map((k) => k.slice(2))];
  const gstins = [...new Set(rows.map((r) => cell(r?.gstin).replace(/\s/g, '').toUpperCase()).filter(Boolean))];

  // The whole company is read, or a person who sees only their own records would make copies of everybody else's.
  const wide = await withCompanyWide(client, async () => ({
    byKey: (await client.query(
      `SELECT CASE k.kind WHEN 'phone' THEN 'p:' ELSE 'e:' END || k.key AS key, k.contact_id AS id FROM contact_point_keys k JOIN contacts c ON c.id = k.contact_id
        WHERE (k.kind = 'phone' AND k.key = ANY($1::text[])) OR (k.kind = 'email' AND k.key = ANY($2::text[])) ORDER BY c.updated_at DESC, c.id`, [phones, emails])).rows,
    companyKeys: (await client.query(
      `SELECT CASE k.kind WHEN 'phone' THEN 'p:' ELSE 'e:' END || k.key AS key, k.company_id AS id FROM company_point_keys k JOIN companies c ON c.id = k.company_id
        WHERE (k.kind = 'phone' AND k.key = ANY($1::text[])) OR (k.kind = 'email' AND k.key = ANY($2::text[])) ORDER BY c.updated_at DESC, c.id`, [phones, emails])).rows,
    byName: (await client.query(
      `SELECT id FROM contacts WHERE lower(regexp_replace(trim(first_name || COALESCE(' ' || last_name, '')), '\\s+', ' ', 'g')) = ANY($1::text[])`, [text('contact')])).rows,
    companies: (await client.query(`SELECT id FROM companies WHERE lower(name) = ANY($1::text[]) OR gstin = ANY($2::text[])`, [text('company'), gstins])).rows,
  }));
  const contactIds = [...new Set([...wide.byKey, ...wide.byName].map((r) => r.id as string))];
  const people = new Map<string, Person>((await withCompanyWide(client, () => client.query(
    `SELECT c.id, trim(c.first_name || COALESCE(' ' || c.last_name, '')) AS name, c.company_id, c.owner_id AS owner FROM contacts c WHERE c.id = ANY($1::uuid[]) ORDER BY c.updated_at DESC, c.id`, [contactIds]
  ))).rows.map((r) => [r.id as string, { ...r, seen: false } as Person]));
  const companyIds = [...new Set([...wide.companies, ...wide.companyKeys].map((r) => r.id as string).concat([...people.values()].map((p) => p.company_id).filter((x): x is string => !!x)))];
  const companies = new Map<string, Company>((await withCompanyWide(client, () => client.query(
    `SELECT id, name, gstin, state_code AS state, owner_id AS owner FROM companies WHERE id = ANY($1::uuid[]) ORDER BY updated_at DESC, id`, [companyIds]
  ))).rows.map((r) => [r.id as string, { ...r, seen: false } as Company]));
  for (const r of (await client.query(`SELECT id FROM contacts WHERE id = ANY($1::uuid[])`, [contactIds])).rows) people.get(r.id as string)!.seen = true;
  for (const r of (await client.query(`SELECT id FROM companies WHERE id = ANY($1::uuid[])`, [companyIds])).rows) companies.get(r.id as string)!.seen = true;
  const names = new Map<string, string>((await client.query(`SELECT id, COALESCE(full_name, email) AS name FROM tenant_members()`)).rows.map((r) => [r.id as string, r.name as string]));

  // They keep the order the records were read in: the one changed last comes first.
  const index = (list: { key: string; id: string }[]) => {
    const m = new Map<string, Set<string>>();
    for (const r of list) m.set(r.key, (m.get(r.key) ?? new Set()).add(r.id));
    return m;
  };
  const contactKeys = index(wide.byKey as { key: string; id: string }[]);
  const companyKeys = index(wide.companyKeys as { key: string; id: string }[]);
  // Looked up by name and GSTIN for every row, so they are indexed once; what a row adds goes in as well.
  const push = <T>(m: Map<string, T[]>, key: string, x: T) => { const l = m.get(key); if (l) l.push(x); else m.set(key, [x]); };
  const [peopleByName, firmsByName, firmsByGstin] = [new Map<string, Person[]>(), new Map<string, Company[]>(), new Map<string, Company[]>()];
  const addPerson = (x: Person) => push(peopleByName, same(x.name), x);
  const addFirm = (x: Company) => { push(firmsByName, same(x.name), x); if (x.gstin) push(firmsByGstin, x.gstin, x); };
  for (const x of people.values()) addPerson(x);
  for (const x of companies.values()) addFirm(x);
  const pick = <T>(m: Map<string, T>, ids: Iterable<string>) => [...new Set(ids)].map((id) => m.get(id)).filter((x): x is T => !!x);
  let last: { contacts: Record<string, unknown>[]; companies: Record<string, unknown>[] } = { contacts: [], companies: [] };
  const fresh = { contacts: new Map<string, Record<string, unknown>>(), companies: new Map<string, Record<string, unknown>>() };
  const hidden = (what: string, owner: string | null) =>
    bad(`This ${what} is already here, but your role does not let you see it. It is with ${(owner && names.get(owner)) || 'nobody'}`);

  type Opts = { create: boolean; mayAdd: { contact: boolean; company: boolean }; needs: { contact: string[]; company: string[] } };
  const findCompany = (r: Record<string, unknown>, o: Opts): Company | null => {
    const name = cut(cell(r?.company), 200);
    const { gstin, state } = parseGstin(cell(r?.gstin).replace(/\s/g, ''));
    if (!name && !gstin) return null;
    const byGstin = (gstin && firmsByGstin.get(gstin)) || [];
    // A name alone means the company of that name; with a GSTIN, only one that has no other GSTIN.
    const byName = name ? (firmsByName.get(same(name)) ?? []).filter((c) => !gstin || !c.gstin) : [];
    const matches = byGstin.length ? byGstin : byName;
    const match = matches.find((c) => c.seen) ?? matches[0];
    if (match) {
      if (!match.seen) throw hidden('company', match.owner);
      return match;
    }
    if (!name) throw bad(`No company has the GSTIN ${gstin}. Add a Company column to add it`);
    if (!o.create) throw bad(`There is no company called “${name}”`);
    if (!o.mayAdd.company) throw bad(`There is no company called “${name}”, and your role does not let you add one`);
    if (o.needs.company.length) throw bad(`Add the company “${name}” first: a new company needs ${o.needs.company.join(', ')}`);
    return { id: randomUUID(), name, gstin, state, seen: true, owner: null, isNew: true };
  };

  return {
    /** The client a row means. What is new is only remembered when `keep` is called, after the rest of the row was found good. */
    find: (r: Record<string, unknown>, o: Opts) => {
      const name = cut(cell(r?.contact), 200);
      const p = points(r, true);
      const keys = keysOf(p);
      const company = findCompany(r, o);
      let person: Person | null = null;
      let isNew = false;
      if (keys.length) {
        const found = pick(people, keys.flatMap((k) => [...(contactKeys.get(k) ?? [])]));
        const seen = found.filter((x) => x.seen);
        const of = (l: Person[]) => (name ? l.find((x) => same(x.name) === same(name)) : undefined);
        person = of(seen) ?? of(found) ?? seen[0] ?? found[0] ?? null;
      } else if (name) {
        const byName = peopleByName.get(same(name)) ?? [];
        const atCompany = company ? byName.filter((x) => x.company_id === company.id) : [];
        const found = atCompany.length ? atCompany : byName;
        const seen = found.filter((x) => x.seen);
        if (seen.length > 1) throw bad(`${seen.length} contacts are called “${name}”. Add their phone or email`);
        // Somebody of the same name at a company the row does not name may be another person: only with nothing to tell them apart is it the same one.
        person = seen[0] ?? null;
      }
      if (person && !person.seen) throw hidden('contact', person.owner);
      // With no company in the row, a number or address that belongs to a company itself is that company's.
      let firm = company;
      if (!firm && !person && !name && keys.length) {
        const found = pick(companies, keys.flatMap((k) => [...(companyKeys.get(k) ?? [])]));
        firm = found.find((c) => c.seen) ?? found[0] ?? null;
        if (firm && !firm.seen) throw hidden('company', firm.owner);
        if (!firm) throw bad('No contact or company has this phone or email. Add a Contact column to add one');
      }
      if (!person && name) {
        if (!o.create) throw bad(`There is no contact called “${name}”${keys.length ? ' with this phone or email' : ''}`);
        if (!o.mayAdd.contact) throw bad(`There is no contact called “${name}”${keys.length ? ' with this phone or email' : ''}, and your role does not let you add one`);
        if (o.needs.contact.length) throw bad(`Add the contact “${name}” first: a new contact needs ${o.needs.contact.join(', ')}`);
        person = { id: randomUUID(), name, company_id: firm?.id ?? null, seen: true, owner: null };
        isNew = true;
      }
      return {
        contact_id: person?.id ?? null,
        contact_company_id: person?.company_id ?? null,
        company_id: firm?.id ?? person?.company_id ?? null,
        keep: () => {
          if (firm?.isNew && !companies.has(firm.id)) {
            companies.set(firm.id, firm);
            addFirm(firm);
            fresh.companies.set(firm.id, { id: firm.id, name: firm.name, gstin: firm.gstin, pan: firm.gstin ? firm.gstin.slice(2, 12) : null, state_code: firm.state });
          }
          if (!isNew || !person) return;
          people.set(person.id, person);
          addPerson(person);
          for (const k of keys) contactKeys.set(k, (contactKeys.get(k) ?? new Set()).add(person.id));
          const [first, ...last] = name.split(/\s+/);
          fresh.contacts.set(person.id, { id: person.id, first_name: cut(first, 100), last_name: cut(last.join(' '), 100) || null, company_id: firm?.id ?? null, state_code: firm?.state ?? null, phones: p.phones, emails: p.emails });
        },
      };
    },
    /** Adds the new clients that the deals going in need; the ones of a row left out are not made. */
    write: async (c: PoolClient, ctx: Ctx, deals: Record<string, any>[]) => {
      const people2 = [...new Set(deals.map((d) => d.contact_id as string))].map((id) => fresh.contacts.get(id)).filter((x): x is Record<string, unknown> => !!x);
      const wanted = new Set([...deals.map((d) => d.company_id as string), ...people2.map((x) => x.company_id as string)]);
      const firms = [...fresh.companies.values()].filter((x) => wanted.has(x.id as string));
      if (firms.length) {
        await c.query(
          `INSERT INTO companies (id, tenant_id, name, gstin, pan, state_code) SELECT x.id, $1, x.name, x.gstin, x.pan, x.state_code
             FROM jsonb_to_recordset($2::jsonb) AS x(id uuid, name text, gstin text, pan text, state_code text)`, [ctx.tenantId, JSON.stringify(firms)]);
      }
      if (people2.length) {
        await c.query(
          `INSERT INTO contacts (id, tenant_id, first_name, last_name, company_id, state_code, phones, emails) SELECT x.id, $1, x.first_name, x.last_name, x.company_id, x.state_code, x.phones, x.emails
             FROM jsonb_to_recordset($2::jsonb) AS x(id uuid, first_name text, last_name text, company_id uuid, state_code text, phones jsonb, emails jsonb)`, [ctx.tenantId, JSON.stringify(people2)]);
      }
      // Written once: the next call adds only what is new since.
      for (const x of people2) fresh.contacts.delete(x.id as string);
      for (const x of firms) fresh.companies.delete(x.id as string);
      last = { contacts: people2, companies: firms };
      return { contacts: people2.length, companies: firms.length };
    },
    /** After a rollback: what the last write added is not there after all, and is added again when somebody needs it. */
    undo: () => {
      for (const x of last.contacts) fresh.contacts.set(x.id as string, x);
      for (const x of last.companies) fresh.companies.set(x.id as string, x);
      last = { contacts: [], companies: [] };
    },
  };
}
