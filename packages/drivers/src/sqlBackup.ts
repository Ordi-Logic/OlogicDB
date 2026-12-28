import { execFile, spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import Database from 'better-sqlite3';
import { exit, journal, toolOutput } from './process';
import { DataError, TIMEOUT_MS, type BackupAccess, type ConnectionConfig } from './types';

/*
 * Sauvegarde et restauration des bases SQL par les outils officiels (SQLite : par son pilote).
 * Les mots de passe leur sont passés par l'environnement ou un fichier : jamais en argument.
 */

export type ToolEngine = 'postgres' | 'mysql' | 'mariadb';

const RESTORE_TIMEOUT_MS = 30 * 60_000;

/** Les noms possibles de chaque outil, le premier trouvé l'emporte. */
const NAMES = {
  postgres: { dump: ['pg_dump'], restore: ['pg_restore'] },
  mysql: { dump: ['mysqldump', 'mariadb-dump'], restore: ['mysql', 'mariadb'] },
  mariadb: { dump: ['mariadb-dump', 'mysqldump'], restore: ['mariadb', 'mysql'] },
};

interface Tool {
  path: string;
  version: string;
  /** MariaDB et MySQL n'ont pas les mêmes options TLS. */
  mariadb: boolean;
}

async function find(names: string[], tools?: string): Promise<Tool | null> {
  for (const name of names) {
    const file = tools ? path.join(tools, name) : name;
    try {
      const { stdout } = await promisify(execFile)(file, ['--version'], { timeout: 10_000 });
      return { path: file, version: /\d+\.\d+(\.\d+)?/.exec(stdout.replace(/^.*?Ver\s+[\d.]+\s+Distrib/, ''))?.[0] ?? '?', mariadb: /MariaDB/i.test(stdout) };
    } catch {
      // Absent : on essaie le suivant.
    }
  }
  return null;
}

/** Version des outils d'un moteur, ou null s'il en manque un. */
export async function sqlToolsVersion(engine: ToolEngine, tools?: string): Promise<string | null> {
  const [dump, restore] = await Promise.all([find(NAMES[engine].dump, tools), find(NAMES[engine].restore, tools)]);
  return dump && restore ? dump.version : null;
}

async function need(names: string[], tools?: string): Promise<Tool> {
  const tool = await find(names, tools);
  if (!tool) throw new DataError('unsupported_operation', names[0]);
  return tool;
}

/** Les outils n'ont pas à connaître l'environnement d'OlogicDB, qui porte sa clé maître. */
const environment = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  PATH: process.env.PATH,
  ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
  ...extra,
});

const postgresEnv = (config: ConnectionConfig) =>
  environment({
    PGHOST: config.host,
    PGPORT: String(config.port ?? 5432),
    PGUSER: config.username,
    PGPASSWORD: config.password,
    PGSSLMODE: !config.tls ? 'disable' : config.tlsVerify ? 'verify-full' : 'require',
    ...(config.tls && config.tlsVerify ? { PGSSLROOTCERT: 'system' } : {}),
    PGCONNECT_TIMEOUT: String(TIMEOUT_MS / 1000),
  });

/** Écrit en chaîne de connexion : un nom de base contenant `=` serait sinon lu comme des paramètres. */
const postgresDatabase = (name: string) => `--dbname=dbname='${name.replace(/[\\']/g, '\\$&')}'`;

/** Valeur d'un fichier d'options MySQL. */
const option = (value: string) => `"${value.replace(/[\\"]/g, '\\$&').replaceAll('\n', '\\n').replaceAll('\r', '\\r')}"`;

/** Fichier d'options lisible du seul serveur, et l'argument qui le désigne. */
async function optionsFile(config: ConnectionConfig, tool: Tool) {
  const tls = tool.mariadb
    ? !config.tls ? ['skip-ssl'] : ['ssl', `ssl-verify-server-cert=${config.tlsVerify ? 1 : 0}`]
    : [`ssl-mode=${!config.tls ? 'DISABLED' : config.tlsVerify ? 'VERIFY_IDENTITY' : 'REQUIRED'}`];
  const dir = await mkdtemp(path.join(tmpdir(), 'ologicdb-tools-'));
  const file = path.join(dir, 'my.cnf');
  await writeFile(
    file,
    [
      '[client]',
      `host=${option(config.host)}`,
      `port=${config.port ?? 3306}`,
      `user=${option(config.username)}`,
      `password=${option(config.password)}`,
      'protocol=tcp',
      'default-character-set=utf8mb4',
      // Un fichier restauré ne doit pas pouvoir faire lire les fichiers de ce serveur.
      'loose-local-infile=0',
      ...tls,
      '',
    ].join('\n'),
    { mode: 0o600 },
  );
  return { argument: `--defaults-file=${file}`, dispose: () => rm(dir, { recursive: true, force: true }) };
}

async function head(file: string, length: number): Promise<string> {
  const handle = await open(file);
  const buffer = Buffer.alloc(length);
  await handle.read(buffer, 0, length, 0).finally(() => handle.close());
  return buffer.toString('latin1');
}

/**
 * Le client de la même version majeure que le serveur, quand il est installé (Debian les range côte à côte) :
 * un `pg_restore` plus récent envoie des réglages qu'un ancien serveur refuse.
 */
const postgresNames = (name: string, major: number, tools?: string) =>
  tools ? [name] : [`/usr/lib/postgresql/${major}/bin/${name}`, name];

export function postgresBackup(config: ConnectionConfig, serverMajor: () => Promise<number>): BackupAccess {
  return {
    extension: 'dump',
    async dump(database, { tools }) {
      const tool = await need(postgresNames('pg_dump', await serverMajor(), tools), tools);
      const child = spawn(tool.path, ['--format=custom', '--no-password', postgresDatabase(database)], {
        env: postgresEnv(config),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return toolOutput(child, async () => {});
    },
    async restore(database, file, { replace, tools }) {
      // Seul le format « custom » : un script SQL passerait par psql et ses commandes locales.
      if ((await head(file, 5)) !== 'PGDMP') throw new DataError('invalid_archive');
      const tool = await need(postgresNames('pg_restore', await serverMajor(), tools), tools);
      const child = spawn(
        tool.path,
        // Les rôles du serveur d'origine peuvent ne pas exister ici.
        ['--single-transaction', '--no-owner', '--no-privileges', '--no-password', ...(replace ? ['--clean', '--if-exists'] : []), postgresDatabase(database), file],
        { env: postgresEnv(config), stdio: ['ignore', 'ignore', 'pipe'], timeout: RESTORE_TIMEOUT_MS },
      );
      const log = journal(child);
      if ((await exit(child)) !== 0) throw new DataError('tool_failed', log.error());
    },
  };
}

export function mysqlBackup(config: ConnectionConfig): BackupAccess {
  const engine = config.engine === 'mariadb' ? 'mariadb' : 'mysql';
  return {
    extension: 'sql',
    async dump(database, { tools }) {
      const tool = await need(NAMES[engine].dump, tools);
      const { argument, dispose } = await optionsFile(config, tool);
      const child = spawn(tool.path, [argument, '--single-transaction', '--routines', '--hex-blob', '--', database], {
        env: environment(),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return toolOutput(child, dispose);
    },
    async restore(database, file, { tools }) {
      const tool = await need(NAMES[engine].restore, tools);
      const { argument, dispose } = await optionsFile(config, tool);
      try {
        // `--binary-mode` retire les commandes du client (`\!`, `system`, `source`), qui agiraient sur ce serveur.
        const child = spawn(tool.path, [argument, '--binary-mode', `--database=${database}`], {
          env: environment(),
          stdio: ['pipe', 'ignore', 'pipe'],
          timeout: RESTORE_TIMEOUT_MS,
        });
        const log = journal(child);
        const done = exit(child);
        // Le client s'arrête à la première erreur : l'écriture du reste échoue alors.
        const sent = pipeline(createReadStream(file), child.stdin!).catch(() => {});
        const code = await done;
        await sent;
        if (code !== 0) throw new DataError('tool_failed', log.error());
      } finally {
        await dispose();
      }
    },
  };
}

export function sqliteBackup(config: ConnectionConfig): BackupAccess {
  return {
    extension: 'db',
    async dump(_database, { dir }): Promise<Readable> {
      // Copie cohérente, même si la base est écrite pendant ce temps.
      const temporary = await mkdtemp(path.join(dir, 'backup-'));
      const dispose = () => rm(temporary, { recursive: true, force: true });
      try {
        const file = path.join(temporary, 'copy.db');
        const db = new Database(config.file, { readonly: true, fileMustExist: true });
        await db.backup(file).finally(() => db.close());
        const stream = createReadStream(file);
        stream.once('close', () => void dispose());
        return stream;
      } catch (err) {
        await dispose();
        throw err;
      }
    },
    async restore(_database, file) {
      let source: Database.Database | undefined;
      try {
        source = new Database(file, { readonly: true, fileMustExist: true });
        const [check] = source.pragma('integrity_check') as { integrity_check: string }[];
        if (check?.integrity_check !== 'ok') throw new DataError('invalid_archive', check?.integrity_check);
      } catch (err) {
        source?.close();
        throw err instanceof DataError ? err : new DataError('invalid_archive', (err as Error).message);
      }
      await source.backup(config.file).finally(() => source.close());
    },
  };
}
