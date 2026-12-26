import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ command }) => ({
  plugins: [react()],
  // Load root .env only during `vite dev`. Production builds default to same-origin
  // relative API/Socket.IO URLs (Option A) unless VITE_API_URL is set in the shell env.
  envDir: command === 'serve' ? '..' : undefined,
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
}));
