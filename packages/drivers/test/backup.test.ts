import { createWriteStream, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import Database from 'better-sqlite3';
import mssql from 'mssql';
import mysql from 'mysql2/promise';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAdapter, sqlToolsVersion, type ConnectionConfig, type ToolEngine } from '../src';
import { ORACLE, oracleSchema, quoted } from './oracle';

const IT = !!process.env.OLOGICDB_IT;
const PASSWORD = 'Test_pass_123';
const base = { host: '127.0.0.1', password: PASSWORD, database: '', file: '', tls: false, tlsVerify: true, srv: false, timeoutMs: 120_000 };
const tmp = mkdtempSync(path.join(tmpdir(), 'ologicdb-backup-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** Les outils PostgreSQL et MySQL ne sont pas installés partout. */
const tools: Partial<Record<ToolEngine, string | null>> = {};
for (const engine of ['postgres', 'mysql', 'mariadb'] as const) tools[engine] = IT ? await sqlToolsVersion(engine) : null;

const DDL = [
  'create table customer (id int primary key, email varchar(120) not null)',
  'create table invoice (id int primary key, customer_id int not null, foreign key (customer_id) references customer(id))',
  "insert into customer values (1, 'été@example.org')",
  'insert into invoice values (10, 1)',
  'create view v_invoice as select id from invoice',
];

interface Target {
  engine: ToolEngine | 'sqlite';
  config: ConnectionConfig;
  /** Base sauvegardée, puis base neuve qui la reçoit. */
  source: string;
  destination: string;
  seed: () => Promise<void>;
}

async function seedMysql(port: number) {
  const c = await mysql.createConnection({ host: '127.0.0.1', port, user: 'root', password: PASSWORD });
  for (const name of ['backup_source', 'backup_copy']) {
    await c.query(`drop database if exists ${name}`);
    await c.query(`create database ${name}`);
  }
  await c.query('use backup_source');
  for (const sql of DDL) await c.query(sql);
  await c.end();
}

const sqliteFile = path.join(tmp, 'shop.db');
const targets: Target[] = [
  {
    engine: 'sqlite',
    config: { ...base, engine: 'sqlite', username: '', file: sqliteFile },
    source: 'main',
    destination: 'main',
    seed: async () => {
      const db = new Database(sqliteFile);
      for (const sql of DDL) db.exec(sql);
      db.close();
    },
  },
  {
    engine: 'postgres',
    config: { ...base, engine: 'postgres', port: 55432, username: 'postgres' },
    source: 'backup_source',
    // Un nom qui serait lu comme une chaîne de connexion s'il n'était pas cité.
    destination: 'backup copy host=nulle.part',
    seed: async () => {
      const options = { host: '127.0.0.1', port: 55432, user: 'postgres', password: PASSWORD };
      const admin = new pg.Client(options);
      await admin.connect();
      for (const name of ['backup_source', 'backup copy host=nulle.part']) {
        await admin.query(`drop database if exists "${name}"`);
        await admin.query(`create database "${name}"`);
      }
      await admin.end();
      const c = new pg.Client({ ...options, database: 'backup_source' });
      await c.connect();
      for (const sql of DDL) await c.query(sql);
      await c.end();
    },
  },
  ...([['mysql', 53306], ['mariadb', 53307]] as const).map(([engine, port]): Target => ({
    engine,
    config: { ...base, engine, port, username: 'root' },
    source: 'backup_source',
    destination: 'backup_copy',
    seed: () => seedMysql(port),
  })),
];

async function save(stream: NodeJS.ReadableStream, name: string) {
  const file = path.join(tmp, name);
  await pipeline(stream, createWriteStream(file));
  return file;
}

describe.each(targets)('sauvegarde $engine', ({ engine, config, source, destination, seed }) => {
  const enabled = engine === 'sqlite' || (IT && !!tools[engine]);
  const adapter = createAdapter(config);
  beforeAll(async () => {
    if (enabled) await seed();
  });
  const rows = async (database: string) =>
    (await adapter.browse({ database, name: 'customer' }, { filters: [], sort: [], limit: 10, offset: 0 })).rows;

  it.runIf(enabled)('restaure ce qu’elle a sauvegardé', async () => {
    const backup = adapter.backup!;
    const file = await save(await backup.dump(source, { dir: tmp }), `${engine}.backup`);
    if (engine === 'sqlite') {
      const db = new Database(sqliteFile);
      db.exec('delete from invoice; delete from customer');
      db.close();
    }
    await backup.restore(destination, file, { replace: false });
    expect(await rows(destination)).toEqual([[1, 'été@example.org']]);
    expect((await adapter.listObjects(destination)).map((o) => o.name)).toContain('v_invoice');
    // Par-dessus une base remplie.
    await backup.restore(destination, file, { replace: true });
    expect(await rows(destination)).toEqual([[1, 'été@example.org']]);
  });

  it.runIf(enabled)('refuse un fichier qui n’est pas une sauvegarde', async () => {
    const file = path.join(tmp, `${engine}.bad`);
    writeFileSync(file, 'n’importe quoi\n');
    await expect(adapter.backup!.restore(destination, file, { replace: false })).rejects.toThrow();
  });

  it.runIf(enabled && (engine === 'mysql' || engine === 'mariadb'))('n’exécute pas les commandes du client', async () => {
    const witness = path.join(tmp, 'executed');
    for (const command of [`\\! touch ${witness}`, `system touch ${witness}`, `select 1; \\! touch ${witness}`]) {
      const file = path.join(tmp, 'commands.sql');
      writeFileSync(file, `${command}\n`);
      await adapter.backup!.restore(destination, file, { replace: false }).catch(() => {});
      expect(existsSync(witness), command).toBe(false);
    }
  });
});

describe('sauvegarde SQL Server', () => {
  const config: ConnectionConfig = { ...base, engine: 'mssql', port: 51433, username: 'sa' };
  const adapter = createAdapter(config);
  const file = `/var/opt/mssql/data/ologicdb-${Date.now()}.bak`;

  beforeAll(async () => {
    if (!IT) return;
    const admin = await new mssql.ConnectionPool({ server: '127.0.0.1', port: 51433, user: 'sa', password: PASSWORD, options: { encrypt: false } }).connect();
    for (const name of ['backup_source', 'backup_copy']) await admin.request().query(`if db_id('${name}') is not null drop database ${name}`);
    await admin.request().query('create database backup_source');
    for (const sql of DDL) await admin.request().batch(`use backup_source; exec(N'${sql.replaceAll("'", "''")}')`);
    await admin.close();
  });

  it.runIf(IT)('sauvegarde sur son disque et restaure, sous un autre nom puis par-dessus', async () => {
    const server = adapter.serverBackup!;
    await server.backup('backup_source', file);
    await expect(server.backup('backup_source', file)).rejects.toMatchObject({ code: 'backup_exists' });
    await server.restore('backup_copy', file, { replace: false });
    await expect(server.restore('backup_copy', file, { replace: false })).rejects.toMatchObject({ code: 'restore_conflict' });
    await server.restore('backup_copy', file, { replace: true });
    const page = await adapter.browse({ database: 'backup_copy', schema: 'dbo', name: 'customer' }, { filters: [], sort: [], limit: 10, offset: 0 });
    expect(page.rows).toHaveLength(1);
    // La base d'origine est restée accessible.
    expect(await adapter.listDatabases()).toContain('backup_source');
  });
});

describe('sauvegarde Oracle', () => {
  const adapter = createAdapter({ ...ORACLE, timeoutMs: 180_000 });
  const file = `DATA_PUMP_DIR:ologicdb-${Date.now()}.dmp`;
  const names = ['customer', 'invoice', 'v_invoice', 'id', 'email', 'customer_id'];
  const rows = async (database: string) =>
    (await adapter.browse({ database, name: 'customer' }, { filters: [], sort: [], limit: 10, offset: 0 })).rows;

  beforeAll(async () => {
    if (!IT) return;
    await oracleSchema(['BACKUP_COPY']);
    await oracleSchema(['BACKUP_SOURCE'], DDL.map((s) => quoted(s, names)));
  });

  it.runIf(IT)('sauvegarde sur son disque et restaure, sous un autre nom puis par-dessus', { timeout: 600_000 }, async () => {
    const server = adapter.serverBackup!;
    await server.backup('BACKUP_SOURCE', file);
    await expect(server.backup('BACKUP_SOURCE', file)).rejects.toMatchObject({ code: 'backup_exists' });

    // Dans un schéma vide, puis par-dessus, puis dans un schéma que la restauration crée.
    await server.restore('BACKUP_COPY', file, { replace: false });
    expect(await rows('BACKUP_COPY')).toEqual([[1, 'été@example.org']]);
    await expect(server.restore('BACKUP_COPY', file, { replace: false })).rejects.toMatchObject({ code: 'restore_conflict' });
    await server.restore('BACKUP_COPY', file, { replace: true });
    expect(await rows('BACKUP_COPY')).toEqual([[1, 'été@example.org']]);
    expect((await adapter.listObjects('BACKUP_COPY')).map((o) => o.name)).toContain('v_invoice');
    await (await adapter.planAdmin('', { kind: 'dropDatabase', name: 'BACKUP_COPY' })).execute();
    await server.restore('BACKUP_COPY', file, { replace: false });
    expect(await rows('BACKUP_COPY')).toHaveLength(1);
    expect(await rows('BACKUP_SOURCE')).toHaveLength(1);
  });

  it.runIf(IT)('refuse un fichier absent ou un schéma d’Oracle, sans rien supprimer', { timeout: 300_000 }, async () => {
    const server = adapter.serverBackup!;
    await expect(server.restore('BACKUP_SOURCE', 'DATA_PUMP_DIR:absent.dmp', { replace: true })).rejects.toMatchObject({ code: 'tool_failed' });
    expect(await rows('BACKUP_SOURCE')).toHaveLength(1);
    await expect(server.backup('SYS', `DATA_PUMP_DIR:sys-${Date.now()}.dmp`)).rejects.toMatchObject({ code: 'forbidden_statement' });
  });
});
