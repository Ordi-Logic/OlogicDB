import { execFile, spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createGunzip } from 'node:zlib';
import { BSON } from 'mongodb';
import { environment, exit, journal, RESTORE_TIMEOUT_MS, toolOutput } from '../process';
import { DataError, type ConnectionConfig, type DocumentAccess } from '../types';
import { target, type Run } from './client';

/*
 * Sauvegarde et restauration par les outils officiels, au format `mongodump --archive`.
 * Les identifiants leur sont passés par un fichier : jamais en argument, visible de tout le système.
 */

const ARCHIVE_MAGIC = 0x8199e26d;
const PRELUDE_MAX = 64 * 1024 * 1024;
const binary = (tools: string | undefined, name: 'mongodump' | 'mongorestore') => (tools ? path.join(tools, name) : name);

/** Version des outils, ou null s'ils manquent. */
export async function mongoToolsVersion(tools?: string): Promise<string | null> {
  try {
    const run = promisify(execFile);
    const [dump] = await Promise.all((['mongodump', 'mongorestore'] as const).map((name) => run(binary(tools, name), ['--version'], { timeout: 10_000, env: environment() })));
    return /version: (\S+)/.exec(dump!.stdout)?.[1] ?? '?';
  } catch {
    return null;
  }
}

/** L'URI de la connexion, identifiants compris, sans base dans le chemin (elle contredirait `--db`). */
export function toolUri(config: ConnectionConfig): string {
  const { url, options } = target(config);
  const match = /^([a-z+]+:\/\/)(?:([^/?]*)@)?([^/?]*)(?:\/([^?]*))?(?:\?(.*))?$/i.exec(url);
  if (!match) throw new DataError('unsupported_operation', 'uri');
  const [, scheme, given, hosts, database, query] = match;
  const user = options.auth?.username
    ? `${encodeURIComponent(options.auth.username)}:${encodeURIComponent(options.auth.password ?? '')}`
    : given;
  const params = new URLSearchParams(query);
  const add = (name: string, value: string | undefined) => value && !params.has(name) && params.set(name, value);
  // Sans `authSource`, c'est la base du chemin qui authentifie.
  if (user) add('authSource', options.authSource ?? database);
  if (!config.uri) {
    if (options.directConnection) add('directConnection', 'true');
    if (options.tls) add('tls', 'true');
  }
  const text = params.toString();
  return `${scheme}${user ? `${user}@` : ''}${hosts}/${text ? `?${text}` : ''}`;
}

/** Fichier de configuration lisible du seul serveur, et les arguments qui le désignent. */
async function configured(config: ConnectionConfig) {
  const dir = await mkdtemp(path.join(tmpdir(), 'ologicdb-tools-'));
  const file = path.join(dir, 'config.yaml');
  await writeFile(file, `uri: ${JSON.stringify(toolUri(config))}\n`, { mode: 0o600 });
  return {
    args: [`--config=${file}`, ...(config.tls && !config.tlsVerify ? ['--tlsInsecure'] : [])],
    dispose: () => rm(dir, { recursive: true, force: true }),
  };
}

/** Collections annoncées en tête d'archive, avant tout document. */
export async function readPrelude(file: string): Promise<{ gzip: boolean; collections: { db: string; name: string }[] }> {
  const handle = await open(file);
  const head = Buffer.alloc(2);
  await handle.read(head, 0, 2, 0).finally(() => handle.close());
  const gzip = head[0] === 0x1f && head[1] === 0x8b;
  const source = createReadStream(file);
  const stream = gzip ? source.pipe(createGunzip()) : source;
  const collections: { db: string; name: string }[] = [];
  let buffer = Buffer.alloc(0);
  let offset = -1;
  let header = true;
  try {
    for await (const chunk of stream) {
      buffer = Buffer.concat([buffer, chunk as Buffer]);
      if (offset < 0) {
        if (buffer.length < 4) continue;
        if (buffer.readUInt32LE(0) !== ARCHIVE_MAGIC) break;
        offset = 4;
      }
      while (buffer.length - offset >= 4) {
        const size = buffer.readInt32LE(offset);
        if (size === -1) return { gzip, collections };
        if (size < 5 || size > PRELUDE_MAX) throw new DataError('invalid_archive');
        if (buffer.length - offset < size) break;
        const document = BSON.deserialize(buffer.subarray(offset, offset + size));
        offset += size;
        // Le premier document décrit l'archive, les suivants une collection chacun.
        if (!header) collections.push({ db: String(document.db), name: String(document.collection) });
        header = false;
      }
      if (buffer.length > PRELUDE_MAX) break;
    }
  } catch (err) {
    if (err instanceof DataError) throw err;
    throw new DataError('invalid_archive', (err as Error).message);
  } finally {
    source.destroy();
  }
  throw new DataError('invalid_archive');
}

/** `*` est un joker pour les motifs de nom de `mongorestore`. */
const literal = (name: string) => name.replace(/[\\*]/g, '\\$&');

type Backup = Pick<DocumentAccess, 'dump' | 'restore'>;

export function mongoBackup(run: Run, config: ConnectionConfig): Backup {
  return {
    async dump(database, { gzip, tools }) {
      const { args, dispose } = await configured(config);
      const child = spawn(binary(tools, 'mongodump'), [...args, `--db=${database}`, '--archive', ...(gzip ? ['--gzip'] : [])], { env: environment(), stdio: ['ignore', 'pipe', 'pipe'] });
      return toolOutput(child, dispose);
    },

    async restore(database, file, { replace, tools }) {
      const { gzip, collections } = await readPrelude(file);
      const sources = [...new Set(collections.map((c) => c.db))];
      if (sources.length !== 1) throw new DataError('invalid_archive', sources.join(', '));
      const from = sources[0]!;
      const existing = await run(async (c) => (await c.db(database).listCollections({}, { nameOnly: true }).toArray()).map((o) => o.name));
      const conflicts = collections.map((c) => c.name).filter((name) => existing.includes(name));
      if (conflicts.length && !replace) throw new DataError('restore_conflict', conflicts.sort().join(', '));

      const { args, dispose } = await configured(config);
      try {
        const child = spawn(binary(tools, 'mongorestore'), [
          ...args,
          `--archive=${file}`,
          ...(gzip ? ['--gzip'] : []),
          `--nsInclude=${literal(from)}.*`,
          ...(from === database ? [] : [`--nsFrom=${literal(from)}.*`, `--nsTo=${literal(database)}.*`]),
          ...(replace ? ['--drop'] : []),
        ], { env: environment(), stdio: ['ignore', 'ignore', 'pipe'], timeout: RESTORE_TIMEOUT_MS });
        const log = journal(child);
        const code = await exit(child);
        if (code !== 0) throw new DataError('tool_failed', log.error());
        const report = /(\d+) document\(s\) restored successfully\. (\d+) document\(s\) failed/.exec(log.text());
        return { collections: collections.length, restored: Number(report?.[1] ?? 0), failed: Number(report?.[2] ?? 0) };
      } finally {
        await dispose();
      }
    },
  };
}
