import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath } from 'node:url'

const { CODESPACES, CODESPACE_NAME, GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN } = process.env
const forwardedHost = CODESPACES === 'true' && CODESPACE_NAME && GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN
  ? CODESPACE_NAME + '-5173.' + GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN
  : undefined

export default defineConfig({
  plugins: [react(), tailwindcss(), {
    name: 'private-preview-manifest',
    apply: 'serve',
    // Private port authentication can redirect manifest fetches across origins.
    transformIndexHtml(html) {
      return forwardedHost ? html.replace(/<link rel="manifest"[^>]*>/, '') : html
    }
  }],
  server: {
    allowedHosts: forwardedHost ? [forwardedHost] : [],
    hmr: forwardedHost ? { protocol: 'wss', host: forwardedHost, clientPort: 443 } : undefined,
    proxy: {
      '/api': 'http://127.0.0.1:3000',
      '/ws': { target: 'ws://127.0.0.1:3000', ws: true, rewriteWsOrigin: false }
    }
  },
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } }
})
