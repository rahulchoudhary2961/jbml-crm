import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Resolves the path aliases declared in tsconfig.json, including the ones
  // added by `nest g library`. Requires Vite 8, which ships this option.
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.spec.ts'],
    // These run against a real database with thousands of rows, so 5 s is too tight on a busy machine.
    testTimeout: 30_000,
    // Seeding and removing a company's worth of rows (cascades, history triggers) in setup and cleanup also takes longer than 10 s on a busy machine.
    hookTimeout: 60_000,
  },
});
