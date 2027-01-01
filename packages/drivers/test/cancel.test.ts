import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BuilderSpec, Engine } from '@ologicdb/shared';
import { createAdapter, type ConnectionConfig } from '../src';
import { ORACLE, oracleSchema } from './oracle';

const IT = !!process.env.OLOGICDB_IT;
const PASSWORD = 'Test_pass_123';
const base = { host: '127.0.0.1', password: PASSWORD, database: '', file: '', username: '', tls: false, tlsVerify: true, srv: false };
const tmp = mkdtempSync(path.join(tmpdir(), 'ologicdb-cancel-'));
const file = path.join(tmp, 'cancel.db');
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

// 3 000 lignes de même clé : la double autojointure en produit 27 milliards.
const ROWS = Array.from({ length: 6 }, () => `insert into cancel_t values ${Array(500).fill('(1)').join(', ')}`);
const SEED = ['create table cancel_t (k int)', ...ROWS];

interface Target {
  engine: Engine;
  config: ConnectionConfig;
  database: string;
  schema?: string;
  seed: () => Promise<void>;
}

async function run(config: ConnectionConfig, database: string, statements: string[]) {
  const db = createAdapter(config);
  for (const s of statements) await db.runQuery(database, s, { maxRows: 1 });
}
const mysqlTarget = (engine: 'mysql' | 'mariadb', port: number): Target => {
  const config: ConnectionConfig = { ...base, engine, port, username: 'root' };
  return {
    engine,
    config,
    database: 'canceltest',
    seed: async () => {
      await run(config, 'mysql', ['create database if not exists canceltest']);
      await run(config, 'canceltest', ['drop table if exists cancel_t', ...SEED]);
    },
  };
};
const postgres: ConnectionConfig = { ...base, engine: 'postgres', port: 55432, username: 'postgres' };
const mssql: ConnectionConfig = { ...base, engine: 'mssql', port: 51433, username: 'sa' };

const targets: Target[] = [
  {
    engine: 'sqlite',
    config: { ...base, engine: 'sqlite', file },
    database: 'main',
    seed: async () => {
      const db = new Database(file);
      for (const s of SEED) db.exec(s);
      db.close();
    },
  },
  { engine: 'postgres', config: postgres, database: 'postgres', schema: 'public', seed: () => run(postgres, 'postgres', ['drop table if exists cancel_t', ...SEED]) },
  mysqlTarget('mysql', 53306),
  mysqlTarget('mariadb', 53307),
  { engine: 'mssql', config: mssql, database: 'master', schema: 'dbo', seed: () => run(mssql, 'master', ['drop table if exists cancel_t', ...SEED]) },
  {
    engine: 'oracle',
    config: ORACLE,
    database: 'CANCELTEST',
    seed: () => oracleSchema(['CANCELTEST'], SEED.map((s) => s.replace('cancel_t', '"cancel_t"').replace('(k int)', '("k" int)'))),
  },
];

describe.each(targets)('abandon du constructeur $engine', ({ engine, config, database, schema, seed }) => {
  const enabled = IT || engine === 'sqlite';
  const db = createAdapter({ ...config, timeoutMs: 60_000 });
  const table = { schema, name: 'cancel_t' };
  const on = { table: 0, column: 'k' };
  const spec: BuilderSpec = {
    from: table,
    joins: [{ type: 'inner', table, left: on, right: 'k' }, { type: 'inner', table, left: on, right: 'k' }],
    columns: [{ table: 0, column: '*', aggregate: 'count' }],
    filters: [],
    sort: [],
    limit: 10,
  };

  beforeAll(async () => {
    if (enabled) await seed();
  }, 60_000);

  it.runIf(enabled)('arrête la requête, y compris sur le serveur', { timeout: 30_000 }, async () => {
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 1500);
    const started = Date.now();
    await expect(db.build(database, spec, { maxRows: 10, signal: abort.signal })).rejects.toMatchObject({ code: 'cancelled' });
    expect(Date.now() - started).toBeLessThan(10_000);
    await stopped();
  });

  it.runIf(enabled)('arrête aussi la requête au dépassement du délai', { timeout: 30_000 }, async () => {
    const short = createAdapter({ ...config, timeoutMs: 1500 });
    await expect(short.build(database, spec, { maxRows: 10 })).rejects.toThrow();
    await stopped();
  });

  async function stopped() {
    if (engine === 'sqlite') return;
    const running = async () => (await db.server!.sessions()).filter((s) => /cancel_t/i.test(s.query)).length;
    await expect.poll(running, { timeout: 10_000 }).toBe(0);
  }
});

describe.runIf(IT)('écriture touchant plusieurs lignes (héritage postgres)', () => {
  const connect = async () => {
    const client = new pg.Client({ host: '127.0.0.1', port: 55432, user: 'postgres', password: PASSWORD });
    await client.connect();
    return client;
  };
  const ref = { database: 'postgres', schema: 'public', name: 'cancel_parent' };

  beforeAll(async () => {
    const client = await connect();
    for (const s of [
      'drop table if exists cancel_child, cancel_parent',
      'create table cancel_parent (id int primary key, v text)',
      'create table cancel_child () inherits (cancel_parent)',
      "insert into cancel_parent values (1, 'parent')",
      "insert into cancel_child values (1, 'enfant')",
    ]) await client.query(s);
    await client.end();
  });

  it('refuse et ne modifie ni ne supprime rien', async () => {
    const db = createAdapter(postgres);
    await expect(db.update(ref, { key: { id: 1 }, values: { v: 'écrasé' } })).rejects.toMatchObject({ code: 'not_editable' });
    await expect(db.remove(ref, { id: 1 })).rejects.toMatchObject({ code: 'not_editable' });
    const client = await connect();
    const { rows } = await client.query('select v from cancel_parent order by v');
    await client.end();
    expect(rows.map((r) => r.v)).toEqual(['enfant', 'parent']);
  });
});
