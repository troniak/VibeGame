import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  root: here,
  // Relative base so the built game works from any folder or static host.
  base: './',
  publicDir: 'public',
  server: {
    port: 5180,
    fs: { allow: ['..'] },
    // `npm run server` listens on 5181; the client connects to /ws on its own origin.
    proxy: { '/ws': { target: 'ws://localhost:5181', ws: true } },
  },
  build: { outDir: '../dist', emptyOutDir: true, chunkSizeWarningLimit: 1200 },
});
