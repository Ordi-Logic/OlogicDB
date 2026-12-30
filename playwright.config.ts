import { rmSync } from 'node:fs';
import { defineConfig } from '@playwright/test';

const dataDir = 'test-results/e2e-data';
// La configuration est relue par les processus de test : ne nettoyer qu'au lancement.
if (!process.env.TEST_WORKER_INDEX) rmSync('test-results/e2e-data', { recursive: true, force: true });

export default defineConfig({
  testDir: 'e2e',
  // Les fichiers partagent un même serveur : l'ordre compte.
  workers: 1,
  outputDir: 'test-results/artifacts',
  use: { baseURL: 'http://127.0.0.1:3399', locale: 'fr-FR', viewport: { width: 1280, height: 800 } },
  webServer: {
    command: 'npx tsx test/e2e-server.ts',
    url: 'http://127.0.0.1:3399/api/status',
    env: { PORT: '3399', OLOGICDB_DATA_DIR: dataDir, OLOGICDB_SETUP_TOKEN: 'jeton-e2e', OLOGICDB_LICENSING: 'off' },
  },
});
