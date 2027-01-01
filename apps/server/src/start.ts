import { randomBytes, type KeyObject } from 'node:crypto';
import { buildApp } from './app';
import { createContext } from './context';
import { createVault, loadKey } from './crypto';
import type { Env } from './env';
import { removeLeftovers } from './leftovers';
import { createCheckin, type CheckinOptions } from './licensing/checkin';
import { openStore, readBootstrap } from './store';

interface Options {
  host: string;
  port: number;
  logger: Parameters<typeof buildApp>[1] extends { logger?: infer L } | undefined ? L : never;
  /** Jeton d'installation imposé ; sinon il est tiré au sort. */
  token?: string;
  /** Pour les tests : autre clé de vérification et autre service de licences. */
  license?: CheckinOptions & { publicKey?: KeyObject };
}

/** Démarre le serveur ; `setupToken` est non nul tant que l'application n'est pas installée. */
export async function startServer(env: Env, { host, port, logger, token, license }: Options) {
  const startedAt = Date.now();
  const vault = createVault(loadKey(env.dataDir, env.secret));
  const choice = readBootstrap(env.dataDir, vault);
  const store = choice ? await openStore(env.dataDir, choice) : null;
  const setupToken = store ? null : (token ?? randomBytes(18).toString('base64url'));

  const ctx = createContext(env, vault, store, setupToken, license?.publicKey);
  if (env.checkin) ctx.checkin = createCheckin(ctx, license);
  const app = await buildApp(ctx, { logger });
  app.addHook('onClose', async () => ctx.checkin?.stop());
  try {
    await app.listen({ host, port });
  } catch (err) {
    await app.close();
    throw err;
  }
  // Une fois le port obtenu : un second lancement, refusé, ne touche à rien.
  await removeLeftovers(env.dataDir, startedAt).catch((err: Error) => app.log.warn(err, 'leftovers'));
  ctx.checkin?.start();
  return { app, setupToken };
}
