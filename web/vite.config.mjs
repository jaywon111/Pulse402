import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

const webRoot = fileURLToPath(new URL('./', import.meta.url));
const projectRoot = fileURLToPath(new URL('../', import.meta.url));

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, projectRoot, ['VITE_API_URL', 'VITE_ALLOWED_HOSTS', 'PORT']);
  let api = '';
  if (env.VITE_API_URL?.trim()) {
    let parsed;
    try { parsed = new URL(env.VITE_API_URL.trim()); } catch { /* Report without echoing the setting. */ }
    if (!parsed || !['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
      throw new Error('VITE_API_URL must be a public HTTP(S) origin, with no credentials or path.');
    }
    api = parsed.origin;
  }
  return {
    root: webRoot,
    envDir: false,
    envPrefix: [],
    plugins: [react()],
    // The public API URL is the only environment setting compiled into the UI.
    define: { __PULSE_API_URL__: JSON.stringify(api) },
    server: {
      host: '0.0.0.0',
      port: 5173,
      strictPort: true,
      allowedHosts: (env.VITE_ALLOWED_HOSTS ?? '').split(',').map((host) => host.trim()).filter(Boolean),
      fs: {
        allow: [webRoot, fileURLToPath(new URL('../shared/', import.meta.url)), fileURLToPath(new URL('../node_modules/', import.meta.url))],
        deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/server/data/**'],
      },
      proxy: { '/api': { target: `http://127.0.0.1:${env.PORT || '4020'}`, changeOrigin: true } },
    },
  };
});
