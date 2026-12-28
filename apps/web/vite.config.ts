import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  resolve: {
    // Monaco embarque sa propre copie de DOMPurify, en retard sur les correctifs : la remplacer
    // par le paquet, que npm met à jour. Vérifié par test/dompurify.test.ts.
    alias: [{ find: /^\.\/dompurify\/dompurify\.js$/, replacement: 'dompurify' }],
  },
  server: { proxy: { '/api': 'http://127.0.0.1:3300' } },
});
