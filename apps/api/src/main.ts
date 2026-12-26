import './load-env.js';
import { HttpAdapterHost, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule, ObserveInstrument } from './app.module.js';
import { useBodyLimits } from './common/body-limits.js';
import { PgExceptionFilter } from './common/pg-exception.filter.js';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    instrument: ObserveInstrument,
  });

  // Database errors caused by bad input become 4xx instead of 500.
  app.useGlobalFilters(new PgExceptionFilter(app.get(HttpAdapterHost).httpAdapter));

  useBodyLimits(app);

  // Enable CORS for the web app
  app.enableCors({
    origin: process.env.CORS_ORIGIN ?? 'http://localhost:3000',
    credentials: true,
  });

  const port = process.env.PORT ?? 3001;
  const server = await app.listen(port);
  // Longer than the web app and usual proxies keep an idle connection: closing it first makes the next request fail now and then.
  server.keepAliveTimeout = 75_000;
  server.headersTimeout = 80_000;
  console.log(`API listening on port ${port}`);
}
await bootstrap();
