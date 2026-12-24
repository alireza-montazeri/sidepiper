import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['{apps,packages,test}/**/*.test.{ts,tsx}'],
    // GitHub's machines are small and shared, and can stand still for seconds. A test that is stuck still fails.
    testTimeout: process.env.CI === undefined ? 5_000 : 20_000,
  },
});
