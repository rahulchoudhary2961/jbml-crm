import { Test } from '@nestjs/testing';
import { expect, it } from 'vitest';

// The other specs build their services by hand, so files that import each other in a circle, or a provider a module forgot, show only here.
it('the whole application can be put together', async () => {
  process.env.AUTOMATION_WORKER = 'off';
  process.env.DATABASE_URL = process.env.TEST_APP_URL ?? process.env.DATABASE_URL;
  const { AppModule } = await import('../src/app.module.js');
  const app = await Test.createTestingModule({ imports: [AppModule] }).compile();
  expect(app).toBeTruthy();
});
