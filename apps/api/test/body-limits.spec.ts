import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Body, Controller, Module, Post } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { useBodyLimits } from '../src/common/body-limits.js';

/** Size limits of JSON requests: a full import goes through, other addresses keep the usual limit and still read their body. */
class Echo {
  size(body: any) {
    return { rows: body?.rows?.length ?? null };
  }
}
Body()(Echo.prototype, 'size', 0);
Reflect.defineMetadata('design:paramtypes', [Object], Echo.prototype, 'size');
Post(['leads/import', 'deals/import', 'companies/import', 'products/import', 'invoices/import', 'record-types/:id/import', 'deals'])(Echo.prototype, 'size', Object.getOwnPropertyDescriptor(Echo.prototype, 'size')!);
Controller()(Echo);
class Root {}
Module({ controllers: [Echo] })(Root);

describe('Request size limits', () => {
  let app: NestExpressApplication, url: string;
  beforeAll(async () => {
    app = await NestFactory.create<NestExpressApplication>(Root, { logger: false });
    useBodyLimits(app);
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  });
  afterAll(() => app.close());
  const post = async (path: string, rows: number) => {
    const r = await fetch(url + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rows: Array.from({ length: rows }, (_, i) => ({ name: `Person ${i}`, note: 'x'.repeat(300) })) }) });
    return [r.status, r.ok ? ((await r.json()) as { rows: number }).rows : null];
  };

  it('takes 5,000 rows on the import addresses', async () => {
    expect(await post('/leads/import', 5000)).toEqual([201, 5000]);
    for (const list of ['deals', 'companies', 'products', 'invoices']) expect(await post(`/${list}/import`, 5000)).toEqual([201, 5000]);
    expect(await post('/record-types/3f2b8c1e-0000-4000-8000-000000000000/import', 5000)).toEqual([201, 5000]);
  });
  it('reads the body of every other address, up to the usual size', async () => {
    expect(await post('/deals', 10)).toEqual([201, 10]);
    expect(await post('/deals', 5000)).toEqual([413, null]);
  });
});
