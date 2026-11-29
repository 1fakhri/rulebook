import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * DEV HARNESS ONLY (`npm run dev:harness`). Serves dev/index.html with `@forge/bridge` replaced by the fixture mock.
 * Port: HARNESS_PORT (default 5179), fixed (strictPort). The production build uses static/ui/vite.config.ts and
 * never sees this directory.
 */
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  root: here('.'),
  plugins: [react()],
  resolve: { alias: { '@forge/bridge': here('./bridgeMock.ts') } },
  server: {
    host: '127.0.0.1',
    port: Number(process.env.HARNESS_PORT ?? 5179),
    strictPort: true,
    fs: { allow: [here('..'), here('../../../src/resolvers')] },
  },
});
