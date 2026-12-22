import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

/**
 * Static (serverless) builds have no server to send headers, so the CSP goes in a meta tag.
 * Only this site and the owner's Backblaze B2 endpoints are reachable; no inline script or style.
 */
function staticCsp(): Plugin {
  const storage = ['https://*.backblazeb2.com', ...(process.env.VITE_S3_TEST_ORIGIN ? [process.env.VITE_S3_TEST_ORIGIN] : [])].join(' ')
  const csp = [
    "default-src 'none'", "script-src 'self' 'wasm-unsafe-eval'", "style-src 'self'", "img-src 'self' data:",
    `media-src 'self' blob: ${storage}`, `connect-src 'self' ${storage}`, "worker-src 'self' blob:", "font-src 'self'",
    "manifest-src 'self'", "base-uri 'none'", "form-action 'none'", "object-src 'none'",
  ].join('; ')
  return {
    name: 'static-csp',
    transformIndexHtml: (html) => process.env.VITE_STORAGE === 'b2'
      ? html.replace('<meta charset="UTF-8" />', `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${csp}" />`)
      : html,
  }
}

// Development: Vite on loopback only, proxying /api to the API process on loopback.
export default defineConfig({
  plugins: [react(), staticCsp()],
  build: { outDir: 'dist/web', emptyOutDir: true, sourcemap: false, target: 'es2022' },
  server: {
    host: '127.0.0.1', port: 5173, strictPort: true,
    proxy: { '/api': { target: 'http://127.0.0.1:4317', changeOrigin: false } },
  },
  worker: { format: 'es' },
})
