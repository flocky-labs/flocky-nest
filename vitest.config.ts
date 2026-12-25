import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@nesty/protocol': r('./packages/protocol/src/index.ts'),
      '@nesty/nest-client': r('./packages/nest-client/src/index.ts'),
      '@nesty/pipelines': r('./packages/pipelines/src/index.ts'),
    },
  },
  test: {
    include: ['packages/*/test/**/*.test.ts', 'tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 15_000,
  },
});
