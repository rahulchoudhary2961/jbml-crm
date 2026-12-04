import { existsSync } from 'node:fs';

// Must be imported before AppModule so module-level env reads see .env values.
if (existsSync('.env')) {
  process.loadEnvFile('.env');
}
