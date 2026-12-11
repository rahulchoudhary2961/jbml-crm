import './load-env.js';
import { HttpAdapterHost, NestFactory } from '@nestjs/core';
import { AppModule, ObserveInstrument } from './app.module.js';
import { PgExceptionFilter } from './common/pg-exception.filter.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    instrument: ObserveInstrument,
  });

  // Database errors caused by bad input become 4xx instead of 500.
  app.useGlobalFilters(new PgExceptionFilter(app.get(HttpAdapterHost).httpAdapter));

  // Enable CORS for the web app
  app.enableCors({
    origin: process.env.CORS_ORIGIN ?? 'http://localhost:3000',
    credentials: true,
  });

  const port = process.env.PORT ?? 3001;
  await app.listen(port);
  console.log(`API listening on port ${port}`);
}
await bootstrap();
