import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
// Forge Custom UI loads assets from a relative path inside its iframe.
export default defineConfig({ plugins: [react()], base: './', build: { outDir: 'build', emptyOutDir: true } });
