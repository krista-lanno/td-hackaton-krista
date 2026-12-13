import { defineConfig } from 'vite';
export default defineConfig({
  build: { outDir: 'dist/client', emptyOutDir: true, target: 'es2022' },
  server: { proxy: { '/ws': { target: 'ws://localhost:8080', ws: true }, '/healthz': 'http://localhost:8080' } },
});
