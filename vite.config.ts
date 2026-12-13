import { defineConfig } from 'vite';
import { resolve } from 'node:path';
export default defineConfig({
  build: { outDir: 'dist/client', emptyOutDir: true, target: 'es2022', rollupOptions: { input: { main: resolve(__dirname, 'index.html'), vanilla: resolve(__dirname, 'examples/vanilla.html'), iframe: resolve(__dirname, 'examples/iframe.html') } } },
  server: { proxy: { '/ws': { target: 'ws://localhost:8080', ws: true }, '/healthz': 'http://localhost:8080', '/api': 'http://localhost:8080', '/openapi.json': 'http://localhost:8080', '/llms.txt': 'http://localhost:8080' } },
});
