import { randomBytes } from 'node:crypto';
import { buildApp } from './app';
import { createContext } from './context';
import { createVault, loadKey } from './crypto';
import type { Env } from './env';
import { openStore, readBootstrap } from './store';

interface Options {
  host: string;
  port: number;
  logger: Parameters<typeof buildApp>[1] extends { logger?: infer L } | undefined ? L : never;
  /** Jeton d'installation imposé ; sinon il est tiré au sort. */
  token?: string;
}

/** Démarre le serveur ; `setupToken` est non nul tant que l'application n'est pas installée. */
export async function startServer(env: Env, { host, port, logger, token }: Options) {
  const vault = createVault(loadKey(env.dataDir, env.secret));
  const choice = readBootstrap(env.dataDir, vault);
  const store = choice ? await openStore(env.dataDir, choice) : null;
  const setupToken = store ? null : (token ?? randomBytes(18).toString('base64url'));

  const app = await buildApp(createContext(env, vault, store, setupToken), { logger });
  try {
    await app.listen({ host, port });
  } catch (err) {
    await app.close();
    throw err;
  }
  return { app, setupToken };
}
