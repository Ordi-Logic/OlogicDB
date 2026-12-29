import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Le proxy suit l'adresse d'écoute de l'API, définie au besoin dans le .env de la racine.
const envFile = fileURLToPath(new URL('../../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);
const { HOST, PORT = '3300' } = process.env;
const apiHost = !HOST || HOST === '0.0.0.0' || HOST === '::' ? '127.0.0.1' : HOST.includes(':') ? `[${HOST}]` : HOST;

export default defineConfig({
  plugins: [react()],
  resolve: {
    // Monaco embarque sa propre copie de DOMPurify, en retard sur les correctifs : la remplacer
    // par le paquet, que npm met à jour. Vérifié par test/dompurify.test.ts.
    alias: [{ find: /^\.\/dompurify\/dompurify\.js$/, replacement: 'dompurify' }],
  },
  server: { proxy: { '/api': `http://${apiHost}:${PORT}` } },
});
