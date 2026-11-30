import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Ziel der API im Entwicklungsserver (E2E-Tests nutzen eine eigene API-Instanz)
const apiTarget = process.env.OKUN_API_TARGET ?? 'http://localhost:4000';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: apiTarget, changeOrigin: false },
      '/p/': { target: apiTarget, changeOrigin: false },
    },
  },
  build: { sourcemap: true, target: 'es2022' },
});
