import { createHash } from 'node:crypto';
import { MongoClient, type MongoClientOptions } from 'mongodb';
import { TIMEOUT_MS, type ConnectionConfig } from '../types';

const IDLE_MS = 5 * 60_000;

export type Run = <T>(fn: (client: MongoClient) => Promise<T>) => Promise<T>;

export function target(config: ConnectionConfig): { url: string; options: MongoClientOptions } {
  const timeouts = {
    serverSelectionTimeoutMS: TIMEOUT_MS,
    connectTimeoutMS: TIMEOUT_MS,
    socketTimeoutMS: config.timeoutMs ?? TIMEOUT_MS,
  };
  const auth = config.username ? { auth: { username: config.username, password: config.password } } : {};
  // URI brute : elle fait foi ; seul le compte de lecture remplace ses identifiants.
  if (config.uri) return { url: config.uri, options: { ...auth, ...timeouts } };
  const authority = config.srv ? config.host : `${config.host}:${config.port ?? 27017}`;
  return {
    url: `mongodb${config.srv ? '+srv' : ''}://${authority}/`,
    options: {
      ...auth,
      ...(config.username ? { authSource: config.database || 'admin' } : {}),
      ...(config.srv ? {} : { directConnection: true }),
      tls: config.tls || config.srv,
      ...(config.tls && !config.tlsVerify ? { tlsAllowInvalidCertificates: true } : {}),
      ...timeouts,
    },
  };
}

interface Entry {
  client: Promise<MongoClient>;
  users: number;
  timer?: NodeJS.Timeout;
}
const cache = new Map<string, Entry>();

const close = (entry: Entry) => {
  clearTimeout(entry.timer);
  return entry.client.then((c) => c.close()).catch(() => {});
};

/** Ferme les clients réutilisés ; à appeler à l'arrêt du serveur. */
export async function closeMongoClients(): Promise<void> {
  const entries = [...cache.values()];
  cache.clear();
  await Promise.all(entries.map(close));
}

/** Client ouvert à la demande, partagé entre les appels, puis fermé après inactivité. */
export function pooled(config: ConnectionConfig): Run {
  return async (fn) => {
    const { url, options } = target(config);
    const key = createHash('sha256').update(JSON.stringify([url, options])).digest('hex');
    let entry = cache.get(key);
    if (!entry) {
      const client = new MongoClient(url, options);
      // Une connexion qui n'aboutit pas ne doit pas continuer à surveiller le serveur.
      const connected = client.connect().catch(async (err) => {
        await client.close().catch(() => {});
        throw err;
      });
      cache.set(key, (entry = { client: connected, users: 0 }));
    }
    clearTimeout(entry.timer);
    entry.users++;
    try {
      return await fn(await entry.client);
    } catch (err) {
      // Une connexion qui n'aboutit pas ne doit pas rester en cache.
      await entry.client.catch(() => cache.delete(key));
      throw err;
    } finally {
      if (--entry.users === 0 && cache.get(key) === entry) {
        const idle = entry;
        idle.timer = setTimeout(() => {
          cache.delete(key);
          void close(idle);
        }, IDLE_MS).unref();
      }
    }
  };
}

/** Client neuf, que l'appelant ferme. */
export async function connect(config: ConnectionConfig): Promise<MongoClient> {
  const { url, options } = target(config);
  const client = new MongoClient(url, options);
  try {
    return await client.connect();
  } catch (err) {
    await client.close().catch(() => {});
    throw err;
  }
}

/** Client neuf, fermé après usage : test de connexion et requêtes interruptibles. */
export function dedicated(config: ConnectionConfig): Run {
  return async (fn) => {
    const { url, options } = target(config);
    const client = new MongoClient(url, options);
    try {
      await client.connect();
      return await fn(client);
    } finally {
      await client.close().catch(() => {});
    }
  };
}
