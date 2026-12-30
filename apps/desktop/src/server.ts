// Processus séparé : le serveur d'OlogicDB, à l'écoute de cette machine seulement.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {} from 'electron';
import { loadEnv } from '../../server/src/env';
import { startServer } from '../../server/src/start';

export interface Ready {
  url: string;
  setupToken: string | null;
}

/** Fixe d'un lancement à l'autre : l'adresse sert au retour du SSO et aux réglages de l'interface. */
const PORT = 3301;

const env = { ...loadEnv(), installType: 'desktop' as const, webDir: path.join(path.dirname(fileURLToPath(import.meta.url)), 'web') };
const start = (port: number) => startServer(env, { host: '127.0.0.1', port, logger: { level: 'warn' } });

const { app, setupToken } = await start(Number(process.env.OLOGICDB_DESKTOP_PORT ?? PORT)).catch((err: NodeJS.ErrnoException) => {
  if (err.code !== 'EADDRINUSE') throw err;
  return start(0);
});
const { port } = app.server.address() as { port: number };
process.parentPort.postMessage({ url: `http://127.0.0.1:${port}`, setupToken } satisfies Ready);
