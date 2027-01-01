import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:4180',
      '/library': 'http://127.0.0.1:4180',
      '/media': 'http://127.0.0.1:4180',
      '/projects-files': 'http://127.0.0.1:4180',
      '/exports': 'http://127.0.0.1:4180',
      '/engine/library': 'http://127.0.0.1:4180',
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
