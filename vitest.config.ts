import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'test/**/*.test.ts', 'static/ui/src/**/*.test.ts', 'static/ui/src/**/*.test.tsx'],
    // The first test of a file that dynamically imports the whole app (src/index.ts) or @atlaskit/tokens can take
    // more than the default 5 s on a loaded machine; that is import time, not a hang.
    testTimeout: 20_000,
  },
});
