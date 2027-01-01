import { createHash } from 'node:crypto';
import type { ConnectionConfig } from './types';

// Connexions SQL réutilisées entre deux lectures. Les écritures et les requêtes saisies
// ont la leur : elles peuvent laisser un état de session.

/** Courte : une connexion inactive empêche de supprimer sa base (PostgreSQL, SQL Server). */
const IDLE_MS = 60_000;
/** Par serveur, tous comptes et bases confondus : `max_connections` est vite atteint. */
const MAX_IDLE = 8;

export interface Lifecycle<C> {
  open: () => Promise<C>;
  /** Le serveur a pu fermer la connexion pendant son inactivité. */
  alive: (connection: C) => Promise<unknown>;
  close: (connection: C) => Promise<unknown>;
}

interface Idle {
  key: string;
  connection: unknown;
  close: () => Promise<unknown>;
  timer: NodeJS.Timeout;
}
/** Par serveur, de la plus ancienne à la plus récente. */
const idle = new Map<string, Idle[]>();
/** Change à chaque vidage : une connexion alors en cours d'usage ne doit pas revenir. */
const generations = new Map<string, number>();

const server = ({ engine, host, port }: ConnectionConfig) => JSON.stringify([engine, host, port ?? null]);

function discard(entry: Idle): Promise<unknown> {
  clearTimeout(entry.timer);
  return entry.close().catch(() => {});
}

function take(name: string, key: string): Idle | undefined {
  const entries = idle.get(name);
  const at = entries?.findLastIndex((e) => e.key === key) ?? -1;
  if (at < 0) return undefined;
  const [entry] = entries!.splice(at, 1);
  clearTimeout(entry!.timer);
  return entry;
}

/**
 * Prête à `fn` une connexion propre à `config` et à `database`, neuve si aucune n'attend.
 * Elle n'est gardée que si `fn` réussit.
 */
export async function reuse<C, T>(config: ConnectionConfig, database: string, lifecycle: Lifecycle<C>, fn: (connection: C) => Promise<T>): Promise<T> {
  const name = server(config);
  const key = createHash('sha256').update(JSON.stringify([config, database])).digest('hex');
  const generation = generations.get(name) ?? 0;

  let connection: C | undefined;
  for (let entry; connection === undefined && (entry = take(name, key)); ) {
    const candidate = entry.connection as C;
    connection = await lifecycle.alive(candidate).then(() => candidate, async () => void (await discard(entry)));
  }
  connection ??= await lifecycle.open();

  let keep = false;
  try {
    const result = await fn(connection);
    keep = (generations.get(name) ?? 0) === generation;
    return result;
  } finally {
    const opened = connection;
    const close = () => lifecycle.close(opened);
    if (!keep) await close().catch(() => {});
    else {
      const entries = idle.get(name) ?? [];
      idle.set(name, entries);
      const entry: Idle = {
        key,
        connection: opened,
        close,
        timer: setTimeout(() => {
          const at = entries.indexOf(entry);
          if (at >= 0) entries.splice(at, 1);
          void discard(entry);
        }, IDLE_MS).unref(),
      };
      entries.push(entry);
      if (entries.length > MAX_IDLE) await discard(entries.shift()!);
    }
  }
}

/** Ferme les connexions en attente vers ce serveur, avant d'y supprimer ou restaurer. */
export async function drainServer(config: ConnectionConfig): Promise<void> {
  const name = server(config);
  generations.set(name, (generations.get(name) ?? 0) + 1);
  await Promise.all((idle.get(name)?.splice(0) ?? []).map(discard));
}

/** Ferme toutes les connexions en attente ; à appeler à l'arrêt du serveur. */
export async function closeSqlPools(): Promise<void> {
  const entries = [...idle.values()].flatMap((list) => list.splice(0));
  await Promise.all(entries.map(discard));
}
