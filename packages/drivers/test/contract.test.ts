import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { MongoClient } from 'mongodb';
import mssql from 'mssql';
import mysql from 'mysql2/promise';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Engine } from '@ologicdb/shared';
import { createAdapter, inferColumns, NotFoundError, type ConnectionConfig } from '../src';
import { ORACLE, oracleSchema, quoted } from './oracle';

const IT = !!process.env.OLOGICDB_IT;
const PASSWORD = 'Test_pass_123';
const base = { host: '127.0.0.1', password: PASSWORD, database: '', file: '', tls: false, tlsVerify: true, srv: false };
const tmp = mkdtempSync(path.join(tmpdir(), 'ologicdb-drivers-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const DDL = [
  'create table customer (id int primary key, email varchar(120) not null unique)',
  'create table invoice (id int primary key, customer_id int not null, amount decimal(10,2) default 0, constraint fk_customer foreign key (customer_id) references customer(id))',
  'create index ix_invoice_customer on invoice (customer_id)',
  'create view v_invoice as select id from invoice',
];

interface Target {
  engine: Engine;
  config: ConnectionConfig;
  database: string;
  schema?: string;
  seed: () => Promise<void>;
}

async function seedMysql(port: number) {
  const c = await mysql.createConnection({ host: '127.0.0.1', port, user: 'root', password: PASSWORD });
  await c.query('drop database if exists contract');
  await c.query('create database contract');
  await c.query('use contract');
  for (const sql of DDL) await c.query(sql);
  await c.end();
}

const targets: Target[] = [
  {
    engine: 'sqlite',
    config: { ...base, engine: 'sqlite', username: '', file: path.join(tmp, 'contract.db') },
    database: 'main',
    seed: async () => {
      const db = new Database(path.join(tmp, 'contract.db'));
      for (const sql of DDL) db.exec(sql);
      db.close();
    },
  },
  {
    engine: 'postgres',
    config: { ...base, engine: 'postgres', port: 55432, username: 'postgres' },
    database: 'contract',
    schema: 'public',
    seed: async () => {
      const admin = new pg.Client({ host: '127.0.0.1', port: 55432, user: 'postgres', password: PASSWORD });
      await admin.connect();
      await admin.query('drop database if exists contract');
      await admin.query('create database contract');
      await admin.end();
      const c = new pg.Client({ host: '127.0.0.1', port: 55432, user: 'postgres', password: PASSWORD, database: 'contract' });
      await c.connect();
      for (const sql of DDL) await c.query(sql);
      await c.end();
    },
  },
  { engine: 'mysql', config: { ...base, engine: 'mysql', port: 53306, username: 'root' }, database: 'contract', seed: () => seedMysql(53306) },
  { engine: 'mariadb', config: { ...base, engine: 'mariadb', port: 53307, username: 'root' }, database: 'contract', seed: () => seedMysql(53307) },
  {
    engine: 'mssql',
    config: { ...base, engine: 'mssql', port: 51433, username: 'sa' },
    database: 'contract',
    schema: 'dbo',
    seed: async () => {
      const options = { server: '127.0.0.1', port: 51433, user: 'sa', password: PASSWORD, options: { encrypt: false } };
      const admin = await new mssql.ConnectionPool(options).connect();
      await admin.request().query("if db_id('contract') is not null drop database contract");
      await admin.request().query('create database contract');
      await admin.close();
      const c = await new mssql.ConnectionPool({ ...options, database: 'contract' }).connect();
      for (const sql of DDL) await c.request().batch(sql);
      await c.close();
    },
  },
  {
    engine: 'oracle',
    config: ORACLE,
    database: 'CONTRACT',
    seed: () =>
      oracleSchema(
        ['CONTRACT'],
        DDL.map((s) => quoted(s, ['customer', 'invoice', 'v_invoice', 'ix_invoice_customer', 'fk_customer', 'id', 'email', 'customer_id', 'amount'])),
      ),
  },
];

describe.each(targets)('adaptateur $engine', ({ engine, config, database, schema, seed }) => {
  const enabled = IT || engine === 'sqlite';
  const adapter = createAdapter(config);
  beforeAll(async () => {
    if (enabled) await seed();
  });

  it.runIf(enabled)('teste la connexion', async () => {
    expect(await adapter.test()).toMatch(/\d/);
  });

  it.runIf(enabled)('liste bases, schémas et objets', async () => {
    expect(await adapter.listDatabases()).toContain(database);
    if (schema) expect(await adapter.listSchemas!(database)).toContain(schema);
    expect(await adapter.listObjects(database, schema)).toEqual([
      { name: 'customer', kind: 'table' },
      { name: 'invoice', kind: 'table' },
      { name: 'v_invoice', kind: 'view' },
    ]);
  });

  it.runIf(enabled)('décrit colonnes, index et clés', async () => {
    const d = await adapter.describe({ database, schema, name: 'invoice' });
    expect(d.columns.map((c) => c.name)).toEqual(['id', 'customer_id', 'amount']);
    expect(d.columns[0]).toMatchObject({ primaryKey: true });
    expect(d.columns[1]).toMatchObject({ primaryKey: false, nullable: false });
    expect(d.columns[2]!.nullable).toBe(true);
    expect(d.columns[2]!.default).toContain('0');
    expect(d.indexes.find((i) => i.name === 'ix_invoice_customer')).toMatchObject({ columns: ['customer_id'], unique: false, primary: false });
    const fk = d.keys.find((k) => k.kind === 'foreign')!;
    expect(fk.columns).toEqual(['customer_id']);
    expect(fk.refTable).toMatch(/customer$/);
    expect(fk.refColumns).toEqual(['id']);
    expect(d.keys.some((k) => k.kind === 'primary')).toBe(true);
  });

  it.runIf(enabled)('lit la structure de toute la base', async () => {
    const found = await adapter.schema!(database);
    const at = schema ? { schema } : {};
    expect(found.truncated).toBe(false);
    expect(found.tables.map((x) => x.name)).toEqual(['customer', 'invoice']);
    expect(found.views).toEqual([{ ...at, name: 'v_invoice' }]);
    const fk = found.tables[1]!.keys.find((k) => k.kind === 'foreign')!;
    expect(fk).toMatchObject({ refTable: 'customer', columns: ['customer_id'], refColumns: ['id'] });
    expect(fk.refSchema).toBeUndefined();
  });

  it.runIf(enabled)('signale un objet inconnu', async () => {
    await expect(adapter.describe({ database, schema, name: 'absent' })).rejects.toBeInstanceOf(NotFoundError);
  });

  it.runIf(enabled && engine !== 'sqlite')('refuse un mauvais mot de passe', async () => {
    await expect(createAdapter({ ...config, password: 'faux' }).test()).rejects.toThrow();
  });
});

describe('adaptateur mongodb', () => {
  const config: ConnectionConfig = { ...base, engine: 'mongodb', port: 57017, username: 'root' };
  const adapter = createAdapter(config);

  beforeAll(async () => {
    if (!IT) return;
    const client = new MongoClient(`mongodb://root:${PASSWORD}@127.0.0.1:57017/`);
    const db = client.db('contract');
    await db.dropDatabase();
    await db.collection('invoice').insertMany([{ amount: 1, note: 'a' }, { amount: 'deux' }]);
    await db.collection('invoice').createIndex({ amount: 1 });
    await db.createCollection('v_invoice', { viewOn: 'invoice', pipeline: [] });
    await client.close();
  });

  it.runIf(IT)('explore collections, champs et index', async () => {
    expect(await adapter.test()).toMatch(/^7\./);
    expect(await adapter.listDatabases()).toContain('contract');
    expect(await adapter.listObjects('contract')).toEqual([
      { name: 'invoice', kind: 'collection' },
      { name: 'v_invoice', kind: 'view' },
    ]);
    const d = await adapter.describe({ database: 'contract', name: 'invoice' });
    expect(d.sampled).toBe(2);
    expect(d.indexes.map((i) => i.name)).toEqual(['_id_', 'amount_1']);
    expect((await adapter.describe({ database: 'contract', name: 'v_invoice' })).indexes).toEqual([]);
    await expect(adapter.describe({ database: 'contract', name: 'absent' })).rejects.toBeInstanceOf(NotFoundError);
  });

  it.runIf(IT)('refuse un mauvais mot de passe', async () => {
    await expect(createAdapter({ ...config, password: 'faux' }).test()).rejects.toThrow();
  });

  it('déduit les champs des documents', () => {
    expect(inferColumns([{ _id: 1, a: 'x', b: null }, { _id: 2, a: 3 }])).toEqual([
      { name: '_id', type: 'number', nullable: false, default: null, primaryKey: true },
      { name: 'a', type: 'number | string', nullable: false, default: null, primaryKey: false },
      { name: 'b', type: 'null', nullable: true, default: null, primaryKey: false },
    ]);
  });
});
