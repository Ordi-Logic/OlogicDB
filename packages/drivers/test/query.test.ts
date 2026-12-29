import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { Int32, MongoClient } from 'mongodb';
import mssql from 'mssql';
import mysql from 'mysql2/promise';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BuilderSpec, Engine } from '@ologicdb/shared';
import { createAdapter, DataError, type ConnectionConfig } from '../src';
import { ORACLE, oracleSchema, quoted } from './oracle';

const IT = !!process.env.OLOGICDB_IT;
const PASSWORD = 'Test_pass_123';
const base = { host: '127.0.0.1', password: PASSWORD, database: '', file: '', username: '', tls: false, tlsVerify: true, srv: false };
const tmp = mkdtempSync(path.join(tmpdir(), 'ologicdb-query-'));
const file = path.join(tmp, 'query.db');
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const SEED = [
  'create table qclient (id int primary key, name varchar(50))',
  'create table qorder (id int primary key, client_id int, amount decimal(10,2))',
  "insert into qclient values (1, 'Ada'), (2, 'O''Brien'), (3, 'Sans commande')",
  'insert into qorder values (1, 1, 10), (2, 1, 25), (3, 2, 7)',
];
const DROP = ['drop table if exists qorder', 'drop table if exists qclient'];

const forOracle = (sql: string) => quoted(sql, ['qclient', 'qorder', 'id', 'name', 'client_id', 'amount']);

interface Target {
  engine: Engine;
  config: ConnectionConfig;
  database: string;
  schema?: string;
  seed: () => Promise<void>;
  slow: string;
}

async function seedMysql(port: number) {
  const c = await mysql.createConnection({ host: '127.0.0.1', port, user: 'root', password: PASSWORD });
  await c.query('create database if not exists querytest');
  await c.query('use querytest');
  for (const s of [...DROP, ...SEED]) await c.query(s);
  await c.end();
}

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
    slow: 'with recursive n(i) as (select 1 union all select i + 1 from n) select count(*) from n',
  },
  {
    engine: 'postgres',
    config: { ...base, engine: 'postgres', port: 55432, username: 'postgres' },
    database: 'postgres',
    schema: 'public',
    seed: async () => {
      const c = new pg.Client({ host: '127.0.0.1', port: 55432, user: 'postgres', password: PASSWORD });
      await c.connect();
      for (const s of [...DROP, ...SEED]) await c.query(s);
      await c.end();
    },
    slow: 'select pg_sleep(20)',
  },
  { engine: 'mysql', config: { ...base, engine: 'mysql', port: 53306, username: 'root' }, database: 'querytest', seed: () => seedMysql(53306), slow: 'select sleep(20)' },
  { engine: 'mariadb', config: { ...base, engine: 'mariadb', port: 53307, username: 'root' }, database: 'querytest', seed: () => seedMysql(53307), slow: 'select sleep(20)' },
  {
    engine: 'mssql',
    config: { ...base, engine: 'mssql', port: 51433, username: 'sa' },
    database: 'master',
    schema: 'dbo',
    seed: async () => {
      const c = await new mssql.ConnectionPool({ server: '127.0.0.1', port: 51433, user: 'sa', password: PASSWORD, options: { encrypt: false } }).connect();
      for (const s of [...DROP, ...SEED]) await c.request().batch(s);
      await c.close();
    },
    slow: "waitfor delay '00:00:20'",
  },
  {
    engine: 'oracle',
    config: ORACLE,
    database: 'QUERYTEST',
    seed: () => oracleSchema(['QUERYTEST'], SEED.map(forOracle)),
    // Un calcul : `dbms_session.sleep` ne se laisse pas interrompre.
    slow: 'select /* sleep */ count(*) from (select level from dual connect by level <= 100000), (select level from dual connect by level <= 100000)',
  },
];

const options = { maxRows: 100 };

describe.each(targets)('requêtes $engine', ({ engine, config, database, schema, seed, slow }) => {
  const enabled = IT || engine === 'sqlite';
  const db = createAdapter(config);
  const sql = (text: string) => (engine === 'oracle' ? forOracle(text) : text);
  const spec = (patch: Partial<BuilderSpec>): BuilderSpec => ({
    from: { schema, name: 'qclient' }, joins: [], columns: [], filters: [], sort: [], limit: 100, ...patch,
  });
  const join: BuilderSpec['joins'] = [{ type: 'left', table: { schema, name: 'qorder' }, left: { table: 0, column: 'id' }, right: 'client_id' }];

  beforeAll(async () => {
    if (enabled) await seed();
  });

  it.runIf(enabled)('exécute une lecture, avec des colonnes de même nom', async () => {
    const [set] = await db.runQuery(database, sql('select c.id, o.id, o.amount from qclient c join qorder o on o.client_id = c.id order by o.id'), options);
    expect(set!.columns).toEqual(['id', 'id', 'amount']);
    expect(set!.rows.map((r) => r.slice(0, 2))).toEqual([[1, 1], [1, 2], [2, 3]]);
    expect(Number(set!.rows[1]![2])).toBe(25);
    expect(set!.truncated).toBe(false);
  });

  it.runIf(enabled)('garde les colonnes d’un résultat vide', async () => {
    const [set] = await db.runQuery(database, sql('select id, name from qclient where id = 99'), options);
    expect(set).toMatchObject({ rows: [], truncated: false });
    if (engine !== 'sqlite' || set!.columns.length) expect(set!.columns).toEqual(['id', 'name']);
  });

  it.runIf(enabled)('limite le nombre de lignes et annonce les écritures', async () => {
    const [set] = await db.runQuery(database, sql('select id from qorder order by id'), { maxRows: 2 });
    expect(set).toMatchObject({ rows: [[1], [2]], truncated: true });
    const [write] = await db.runQuery(database, sql('update qorder set amount = amount where client_id = 1'), options);
    expect(write!.affected).toBe(2);
  });

  it.runIf(enabled)('remonte les erreurs du moteur', async () => {
    await expect(db.runQuery(database, sql('select * from table_absente'), options)).rejects.toThrow(/table_absente|absente/i);
  });

  it.runIf(enabled)('interrompt une requête abandonnée ou trop longue', async () => {
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 800);
    const started = Date.now();
    await expect(db.runQuery(database, slow, { ...options, signal: abort.signal })).rejects.toMatchObject({ code: 'cancelled' });
    expect(Date.now() - started).toBeLessThan(8000);

    // Selon le moteur, le dépassement de délai se traduit par une erreur ou par une interruption.
    const short = createAdapter({ ...config, timeoutMs: 1000 });
    const result = await short.runQuery(database, slow, options).then((r) => r, (e: Error) => e);
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(result).toBeDefined();
  });

  it.runIf(enabled)('liste tables et colonnes', async () => {
    const tables = await db.listColumns(database);
    const order = tables.find((t) => t.name === 'qorder')!;
    expect(order).toMatchObject({ ...(schema ? { schema } : {}), name: 'qorder', columns: ['id', 'client_id', 'amount'] });
    expect(order.types).toHaveLength(3);
    expect(order.types!.every(Boolean)).toBe(true);
  });

  it.runIf(enabled)('construit filtres, tri et jointure', async () => {
    const built = await db.build(
      database,
      spec({
        joins: join,
        columns: [{ table: 0, column: 'name' }, { table: 1, column: 'amount' }],
        filters: [{ table: 1, column: 'amount', op: 'gt', value: '8' }],
        sort: [{ output: 1, dir: 'desc' }],
      }),
      options,
    );
    expect(built.set.columns).toEqual(['qclient.name', 'qorder.amount']);
    expect(built.set.rows.map((r) => [r[0], Number(r[1])])).toEqual([['Ada', 25], ['Ada', 10]]);
    // Le texte proposé à l'utilisateur est exécutable tel quel et donne le même résultat.
    expect((await db.runQuery(database, built.text, options))[0]!.rows).toHaveLength(2);
  });

  it.runIf(enabled)('construit des agrégats', async () => {
    const built = await db.build(
      database,
      spec({
        joins: join,
        columns: [{ table: 0, column: 'name' }, { table: 1, column: 'id', aggregate: 'count' }, { table: 1, column: 'amount', aggregate: 'sum' }],
        sort: [{ output: 1, dir: 'desc' }, { output: 0, dir: 'asc' }],
      }),
      options,
    );
    expect(built.set.columns).toEqual(['qclient.name', 'count(qorder.id)', 'sum(qorder.amount)']);
    expect(built.set.rows.map((r) => [r[0], Number(r[1]), r[2] === null ? null : Number(r[2])])).toEqual([
      ['Ada', 2, 35],
      ["O'Brien", 1, 7],
      ['Sans commande', 0, null],
    ]);
    const all = await db.build(database, spec({ columns: [{ table: 0, column: '*', aggregate: 'count' }] }), options);
    expect(Number(all.set.rows[0]![0])).toBe(3);
  });

  it.runIf(enabled)('échappe les valeurs du texte proposé', async () => {
    const value = `O'Brien\\' ; drop table qorder; --`;
    const built = await db.build(database, spec({ filters: [{ table: 0, column: 'name', op: 'eq', value }] }), options);
    expect(built.set.rows).toEqual([]);
    expect((await db.runQuery(database, built.text, options))[0]!.rows).toEqual([]);
    expect((await db.listColumns(database)).some((t) => t.name === 'qorder')).toBe(true);
  });

  it.runIf(enabled)('refuse une colonne inventée ou une jointure incohérente', async () => {
    await expect(db.build(database, spec({ columns: [{ table: 0, column: 'id) from x --' }] }), options)).rejects.toBeInstanceOf(DataError);
    await expect(db.build(database, spec({ columns: [{ table: 4, column: 'id' }] }), options)).rejects.toBeInstanceOf(DataError);
    await expect(db.build(database, spec({ joins: [{ ...join[0]!, left: { table: 1, column: 'id' } }] }), options)).rejects.toBeInstanceOf(DataError);
  });
});

describe('garde-fous SQLite', () => {
  const db = createAdapter({ ...base, engine: 'sqlite', file });

  it.each([
    `attach database '${tmp}/autre.db' as x`,
    `  /* c */ -- d\n ATTACH '${tmp}/autre.db' as x`,
    `;attach '${tmp}/autre.db' as x`,
    "vacuum into '/tmp/copie.db'",
    'detach x',
    'begin',
  ])('refuse %s', async (text) => {
    await expect(db.runQuery('main', text, options)).rejects.toMatchObject({ code: 'forbidden_statement' });
  });

  it('liste le reste du schéma malgré une vue cassée', async () => {
    const raw = new Database(file);
    raw.exec('create table temporaire (x); create view casse as select x from temporaire; drop table temporaire');
    raw.close();
    const names = (await db.listColumns('main')).map((t) => t.name);
    expect(names).toContain('qorder');
    expect(names).not.toContain('casse');
    await db.runQuery('main', 'drop view casse', options);
  });

  it('n’écrit pas quand la connexion est en lecture seule', async () => {
    const readOnly = createAdapter({ ...base, engine: 'sqlite', file, readOnly: true });
    await expect(readOnly.runQuery('main', 'delete from qorder', options)).rejects.toThrow(/readonly/i);
    await expect(readOnly.runQuery('main', 'select 1; delete from qorder', options)).rejects.toThrow();
  });
});

describe.runIf(IT)('requêtes mongodb', () => {
  const db = createAdapter({ ...base, engine: 'mongodb', port: 57017, username: 'root' });
  const client = new MongoClient(`mongodb://root:${PASSWORD}@127.0.0.1:57017/`);
  const run = async (q: object, maxRows = 100) => (await db.runQuery('querytest', JSON.stringify(q), { maxRows }))[0]!;
  const spec = (patch: Partial<BuilderSpec>): BuilderSpec => ({ from: { name: 'clients' }, joins: [], columns: [], filters: [], sort: [], limit: 100, ...patch });
  const join: BuilderSpec['joins'] = [{ type: 'left', table: { name: 'orders' }, left: { table: 0, column: 'code' }, right: 'client' }];

  beforeAll(async () => {
    const d = client.db('querytest');
    await d.dropDatabase();
    await d.collection('clients').insertMany([{ code: 1, name: 'Ada' }, { code: 2, name: 'Bob' }, { code: 3, name: 'Sans' }]);
    await d.collection('orders').insertMany([{ client: 1, amount: new Int32(10) }, { client: 1, amount: new Int32(25) }, { client: 2, amount: new Int32(7) }]);
  });
  afterAll(() => client.close());

  it('exécute find, aggregate et une commande', async () => {
    const found = await run({ collection: 'clients', find: { code: { $lt: 3 } }, sort: { code: -1 }, projection: { _id: 0, name: 1 } });
    expect(found).toMatchObject({ columns: ['name'], rows: [['Bob'], ['Ada']] });
    expect((await run({ collection: 'orders', aggregate: [{ $group: { _id: null, n: { $sum: 1 } } }] })).rows).toEqual([[null, 3]]);
    expect((await run({ collection: 'orders' }, 2)).truncated).toBe(true);
    const command = await run({ command: { count: 'orders' } });
    expect(command.rows[0]![command.columns.indexOf('n')]).toBe(3);
  });

  it('n’évalue pas de code et refuse les requêtes mal formées', async () => {
    for (const text of ['db.clients.find()', '{oups', '[]', '{"find": {}}']) {
      await expect(db.runQuery('querytest', text, options)).rejects.toMatchObject({ code: 'invalid_query' });
    }
  });

  it('ne lit les champs qu’à la demande, et ne rend que leurs noms et types', async () => {
    expect(await db.listColumns('querytest')).toContainEqual({ name: 'clients', columns: [] });
    const clients = (await db.listColumns('querytest', { sampleFields: true })).find((t) => t.name === 'clients')!;
    expect(clients.columns).toEqual(['_id', 'code', 'name']);
    expect(clients.types).toEqual(['ObjectId', 'number', 'string']);
    expect(JSON.stringify(clients)).not.toContain('Ada');
  });

  it('construit filtres, jointure, tri et agrégats', async () => {
    const built = await db.build(
      'querytest',
      spec({ joins: join, columns: [{ table: 0, column: 'name' }, { table: 1, column: 'amount' }], filters: [{ table: 1, column: 'amount', op: 'gt', value: '8' }], sort: [{ output: 1, dir: 'desc' }] }),
      options,
    );
    expect(built.set).toMatchObject({ columns: ['clients.name', 'orders.amount'], rows: [['Ada', 25], ['Ada', 10]] });
    expect((await db.runQuery('querytest', built.text, options))[0]!.rows).toHaveLength(2);

    const grouped = await db.build(
      'querytest',
      spec({ joins: join, columns: [{ table: 0, column: 'name' }, { table: 1, column: 'amount', aggregate: 'count' }, { table: 1, column: 'amount', aggregate: 'sum' }], sort: [{ output: 0, dir: 'asc' }] }),
      options,
    );
    expect(grouped.set.rows).toEqual([['Ada', 2, 35], ['Bob', 1, 7], ['Sans', 0, 0]]);
    await expect(db.build('querytest', spec({ columns: [{ table: 0, column: '$where' }] }), options)).rejects.toMatchObject({ code: 'invalid_column' });
  });
});
