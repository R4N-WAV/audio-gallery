import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Development: Vite on loopback only, proxying /api to the API process on loopback.
export default defineConfig({
  plugins: [react()],
  build: { outDir: 'dist/web', emptyOutDir: true, sourcemap: false, target: 'es2022' },
  server: {
    host: '127.0.0.1', port: 5173, strictPort: true,
    proxy: { '/api': { target: 'http://127.0.0.1:4317', changeOrigin: false } },
  },
  worker: { format: 'es' },
})
