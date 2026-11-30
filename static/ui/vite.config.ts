import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { adsTokens } from './adsTokensPlugin';
// Forge Custom UI loads assets from a relative path inside its iframe.
export default defineConfig({ plugins: [adsTokens(), react()], base: './', build: { outDir: 'build', emptyOutDir: true } });
