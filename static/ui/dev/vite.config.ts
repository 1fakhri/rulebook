import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { adsTokens } from '../adsTokensPlugin';

/**
 * DEV HARNESS ONLY (`npm run dev:harness`). Serves dev/index.html with `@forge/bridge` replaced by the fixture mock.
 * Port: HARNESS_PORT (default 5179), fixed (strictPort). The production build uses static/ui/vite.config.ts and
 * never sees this directory.
 */
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  root: here('.'),
  base: './',
  plugins: [adsTokens(), react()],
  // `npm run build:harness`: a static harness build, served under a strict CSP to check production styling.
  build: { outDir: here('../harness-build'), emptyOutDir: true },
  resolve: { alias: { '@forge/bridge': here('./bridgeMock.ts') } },
  server: {
    host: '127.0.0.1',
    port: Number(process.env.HARNESS_PORT ?? 5179),
    strictPort: true,
    fs: { allow: [here('..'), here('../../icons'), here('../../../src/resolvers')] },
  },
});
