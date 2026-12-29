import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { Double, Int32, Long, MongoClient, ObjectId } from 'mongodb';
import mssql from 'mssql';
import mysql from 'mysql2/promise';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Engine } from '@ologicdb/shared';
import { createAdapter, DataError, type ConnectionConfig, type ObjectRef, type RawPage } from '../src';
import { ORACLE, oracleSchema, quoted } from './oracle';

const IT = !!process.env.OLOGICDB_IT;
const PASSWORD = 'Test_pass_123';
const base = { host: '127.0.0.1', password: PASSWORD, database: '', file: '', username: '', tls: false, tlsVerify: true, srv: false };
const tmp = mkdtempSync(path.join(tmpdir(), 'ologicdb-data-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

interface Target {
  engine: Engine;
  config: ConnectionConfig;
  ref: Omit<ObjectRef, 'name'>;
  sql: (statements: string[]) => Promise<void>;
  types: { dec: string; when: string; bin: string; bool: string; text: string };
  sample: { when: string; bin: string };
}

async function runMysql(port: number, statements: string[]) {
  const c = await mysql.createConnection({ host: '127.0.0.1', port, user: 'root', password: PASSWORD });
  await c.query('create database if not exists datatest');
  await c.query('use datatest');
  for (const s of statements) await c.query(s);
  await c.end();
}

const targets: Target[] = [
  {
    engine: 'sqlite',
    config: { ...base, engine: 'sqlite', file: path.join(tmp, 'data.db') },
    ref: { database: 'main' },
    sql: async (statements) => {
      const db = new Database(path.join(tmp, 'data.db'));
      for (const s of statements) db.exec(s);
      db.close();
    },
    // SQLite n'a pas de type décimal exact : la valeur est conservée en texte.
    types: { dec: 'text', when: 'text', bin: 'blob', bool: 'integer', text: 'text' },
    sample: { when: '2026-03-01 12:30:45', bin: "x'00ff10'" },
  },
  {
    engine: 'postgres',
    config: { ...base, engine: 'postgres', port: 55432, username: 'postgres' },
    ref: { database: 'postgres', schema: 'public' },
    sql: async (statements) => {
      const c = new pg.Client({ host: '127.0.0.1', port: 55432, user: 'postgres', password: PASSWORD });
      await c.connect();
      for (const s of statements) await c.query(s);
      await c.end();
    },
    types: { dec: 'decimal(30,10)', when: 'timestamp(6)', bin: 'bytea', bool: 'boolean', text: 'text' },
    sample: { when: '2026-03-01 12:30:45.123456', bin: "'\\x00ff10'" },
  },
  ...(['mysql', 'mariadb'] as const).map((engine): Target => {
    const port = engine === 'mysql' ? 53306 : 53307;
    return {
      engine,
      config: { ...base, engine, port, username: 'root' },
      ref: { database: 'datatest' },
      sql: (statements) => runMysql(port, statements),
      types: { dec: 'decimal(30,10)', when: 'datetime(6)', bin: 'varbinary(20)', bool: 'boolean', text: 'text' },
      sample: { when: '2026-03-01 12:30:45.123456', bin: "x'00ff10'" },
    };
  }),
  {
    engine: 'mssql',
    config: { ...base, engine: 'mssql', port: 51433, username: 'sa' },
    ref: { database: 'master', schema: 'dbo' },
    sql: async (statements) => {
      const c = await new mssql.ConnectionPool({ server: '127.0.0.1', port: 51433, user: 'sa', password: PASSWORD, options: { encrypt: false } }).connect();
      for (const s of statements) await c.request().batch(s);
      await c.close();
    },
    types: { dec: 'decimal(30,10)', when: 'datetime2(7)', bin: 'varbinary(20)', bool: 'bit', text: 'nvarchar(max)' },
    sample: { when: '2026-03-01 12:30:45.1234567', bin: '0x00ff10' },
  },
  {
    engine: 'oracle',
    config: ORACLE,
    ref: { database: 'DATATEST' },
    sql: (statements) =>
      oracleSchema(
        ['DATATEST'],
        statements
          .filter((s) => !s.startsWith('drop table'))
          .map((s) => quoted(s.replace('bigint', 'number(19)'), ['item', 'pair', 'nokey', 'id', 'label', 'amount', 'big', 'flag', 'at', 'note', 'data', 'qty', 'a', 'b', 'v'])),
      ),
    types: { dec: 'decimal(30,10)', when: 'timestamp(6)', bin: 'raw(20)', bool: 'number(1)', text: 'clob' },
    sample: { when: '2026-03-01 12:30:45.123456', bin: "hextoraw('00ff10')" },
  },
];

const all = { filters: [], sort: [], limit: 50, offset: 0 };
/** Ligne d'une page sous forme d'objet. */
const row = (page: RawPage, i: number) => Object.fromEntries(page.columns.map((c, j) => [c.name, page.rows[i]![j]]));

describe.each(targets)('données $engine', ({ engine, config, ref, sql, types, sample }) => {
  const enabled = IT || engine === 'sqlite';
  const data = createAdapter(config);
  const item = { ...ref, name: 'item' };
  const BIG = '9223372036854775001';
  const DEC = '12345678901234567.1234567891';
  const HOSTILE = `O'Brien "x" \\ ; drop table item; -- [é] 100%_`;

  beforeAll(async () => {
    if (!enabled) return;
    await sql([
      'drop table if exists item',
      'drop table if exists pair',
      'drop table if exists nokey',
      `create table item (id int primary key, label varchar(200), amount ${types.dec}, big bigint, flag ${types.bool}, at ${types.when}, note ${types.text}, data ${types.bin}, qty int default 7)`,
      `insert into item (id, label, amount, big, flag, at, note, data) values (1, 'alpha', '${DEC}', ${BIG}, ${engine === 'postgres' ? 'true' : 1}, '${sample.when}', 'n1', ${sample.bin})`,
      "insert into item (id, label, qty) values (2, 'beta_1', 20), (10, 'betax1', 3)",
      'create table pair (a int not null, b varchar(20) not null, v varchar(20), unique (a, b))',
      "insert into pair values (1, 'x', 'v1'), (1, 'y', 'v2')",
      'create table nokey (v int)',
      'insert into nokey values (1), (1)',
    ]);
  });

  it.runIf(enabled)('lit sans perte de précision', async () => {
    const page = await data.browse(item, all);
    expect(page.hasMore).toBe(false);
    expect(row(page, 0)).toMatchObject({ id: 1, label: 'alpha', amount: DEC, big: BIG, qty: 7 });
    expect(row(page, 0).at).toBe(sample.when);
    expect(Buffer.from(row(page, 0).data as Buffer)).toEqual(Buffer.from([0, 255, 16]));
    expect(row(page, 1)).toMatchObject({ amount: null, data: null });
    expect(page.rowKeys).toEqual([{ id: 1 }, { id: 2 }, { id: 10 }]);
    expect(page.columns.find((c) => c.name === 'data')!.readOnly).toBe(true);
  });

  it.runIf(enabled)('trie selon les valeurs et pagine', async () => {
    const page = await data.browse(item, { ...all, sort: [{ column: 'id', dir: 'desc' }], limit: 2 });
    expect(page.rows.map((r) => r[0])).toEqual([10, 2]);
    expect(page.hasMore).toBe(true);
    const next = await data.browse(item, { ...all, sort: [{ column: 'id', dir: 'desc' }], limit: 2, offset: 2 });
    expect(next.rows.map((r) => r[0])).toEqual([1]);
    // Tri numérique et non alphabétique sur une colonne décimale ou entière.
    expect((await data.browse(item, { ...all, sort: [{ column: 'qty', dir: 'asc' }] })).rows.map((r) => r[0])).toEqual([10, 1, 2]);
  });

  it.runIf(enabled)('filtre, sans interpréter les jokers saisis', async () => {
    const ids = async (column: string, op: 'eq' | 'gt' | 'contains' | 'startsWith' | 'isNull' | 'notNull', value?: string) =>
      (await data.browse(item, { ...all, filters: [{ column, op, value }] })).rows.map((r) => r[0]);
    expect(await ids('label', 'contains', 'a_1')).toEqual([2]);
    expect(await ids('label', 'startsWith', 'bet')).toEqual([2, 10]);
    expect(await ids('label', 'contains', '%')).toEqual([]);
    expect(await ids('id', 'gt', '1')).toEqual([2, 10]);
    expect(await ids('at', 'notNull')).toEqual([1]);
    expect(await ids('at', 'isNull')).toEqual([2, 10]);
    expect(await ids('label', 'eq', "alpha' or '1'='1")).toEqual([]);
    expect(await data.count(item, [{ column: 'id', op: 'lt', value: '5' }])).toBe(2);
  });

  it.runIf(enabled)('refuse une colonne inconnue', async () => {
    const column = 'id; drop table item';
    await expect(data.browse(item, { ...all, filters: [{ column, op: 'eq', value: '1' }] })).rejects.toMatchObject({ code: 'invalid_column' });
    await expect(data.browse(item, { ...all, sort: [{ column, dir: 'asc' }] })).rejects.toMatchObject({ code: 'invalid_column' });
    await expect(data.insert(item, { values: { [column]: 1 } })).rejects.toBeInstanceOf(DataError);
  });

  it.runIf(enabled)('ajoute, modifie et supprime une ligne', async () => {
    await data.insert(item, { values: { id: 3, label: HOSTILE, amount: DEC, big: BIG, at: sample.when, flag: false } });
    const only = async () => row(await data.browse(item, { ...all, filters: [{ column: 'id', op: 'eq', value: '3' }] }), 0);
    expect(await only()).toMatchObject({ label: HOSTILE, amount: DEC, big: BIG, at: sample.when, qty: 7 });

    await data.update(item, { key: { id: 3 }, values: { label: 'modifié', amount: null, qty: 8 } });
    expect(await only()).toMatchObject({ label: 'modifié', amount: null, qty: 8, big: BIG });
    // Réécrire la même valeur n'est pas une ligne introuvable.
    await data.update(item, { key: { id: 3 }, values: { qty: 8 } });

    await data.remove(item, { id: 3 });
    await expect(data.remove(item, { id: 3 })).rejects.toMatchObject({ code: 'row_not_found' });
    await expect(data.update(item, { key: { id: 3 }, values: { qty: 1 } })).rejects.toMatchObject({ code: 'row_not_found' });
  });

  it.runIf(enabled)('n’écrit pas dans une colonne binaire', async () => {
    await expect(data.update(item, { key: { id: 1 }, values: { data: 'x' } })).rejects.toMatchObject({ code: 'not_editable' });
  });

  it.runIf(enabled)('rejette une valeur invalide au lieu de la tronquer', async () => {
    // SQLite accepte par conception n'importe quelle valeur dans n'importe quelle colonne.
    if (engine === 'sqlite') return;
    await expect(data.update(item, { key: { id: 1 }, values: { qty: 'abc' } })).rejects.toThrow();
    await expect(data.insert(item, { values: { id: 1 } })).rejects.toThrow();
  });

  it.runIf(enabled)('identifie une ligne par une contrainte d’unicité composée', async () => {
    const pair = { ...ref, name: 'pair' };
    const page = await data.browse(pair, all);
    expect(page.rowKeys[1]).toEqual({ a: 1, b: 'y' });
    // Une partie de la clé viserait plusieurs lignes.
    await expect(data.remove(pair, { a: 1 })).rejects.toMatchObject({ code: 'not_editable' });
    await data.update(pair, { key: page.rowKeys[1]!, values: { v: 'v3' } });
    expect((await data.browse(pair, all)).rows.map((r) => r[2])).toEqual(['v1', 'v3']);
  });

  it.runIf(enabled)('laisse en lecture seule une table sans clé, hors ajout', async () => {
    const nokey = { ...ref, name: 'nokey' };
    expect((await data.browse(nokey, all)).rowKeys).toEqual([null, null]);
    await expect(data.remove(nokey, { v: 1 })).rejects.toMatchObject({ code: 'not_editable' });
    await data.insert(nokey, { values: {} });
    expect(await data.count(nokey, [])).toBe(3);
  });
});

describe.runIf(IT)('données mongodb', () => {
  const data = createAdapter({ ...base, engine: 'mongodb', port: 57017, username: 'root' });
  const item = { database: 'datatest', name: 'item' };
  const client = new MongoClient(`mongodb://root:${PASSWORD}@127.0.0.1:57017/`);
  const collection = client.db('datatest').collection('item');
  const id = new ObjectId();

  beforeAll(async () => {
    await client.db('datatest').dropDatabase();
    await collection.insertMany([
      { _id: id, label: 'alpha', n: new Int32(1), d: new Double(2), big: Long.fromString('9223372036854775001'), at: new Date('2026-03-01T12:30:45.123Z'), sub: { d: new Double(3) } },
      { label: 'a.b', n: new Int32(5) },
    ]);
  });
  afterAll(() => client.close());

  it('lit, trie et filtre', async () => {
    const page = await data.browse(item, { ...all, sort: [{ column: 'n', dir: 'desc' }] });
    expect(page.rows.map((r) => r[1])).toEqual(['a.b', 'alpha']);
    const ids = async (column: string, op: 'eq' | 'contains' | 'isNull', value?: string) =>
      (await data.browse(item, { ...all, filters: [{ column, op, value }] })).rows.length;
    expect(await ids('_id', 'eq', id.toHexString())).toBe(1);
    expect(await ids('n', 'eq', '5')).toBe(1);
    expect(await ids('label', 'contains', '.')).toBe(1);
    expect(await ids('at', 'isNull')).toBe(1);
    expect(await ids('label', 'eq', '{"$ne":null}')).toBe(0);
    await expect(data.count(item, [{ column: '$where', op: 'eq', value: '1' }])).rejects.toMatchObject({ code: 'invalid_column' });
  });

  it('modifie un document en conservant les types non touchés', async () => {
    const page = await data.browse(item, { ...all, filters: [{ column: '_id', op: 'eq', value: id.toHexString() }] });
    const original = page.documents![0]!;
    const document = JSON.stringify({ ...JSON.parse(original), label: 'gamma' });
    await data.update(item, { key: page.rowKeys[0]!, original, document });

    const stored = (await collection.findOne({ _id: id }, { promoteValues: false }))!;
    expect(stored.label).toBe('gamma');
    expect(stored.n).toBeInstanceOf(Int32);
    expect(stored.d).toBeInstanceOf(Double);
    expect(stored.sub.d).toBeInstanceOf(Double);
    expect(stored.big.toString()).toBe('9223372036854775001');
    expect(stored.at).toBeInstanceOf(Date);

    // L'original ne correspond plus : quelqu'un a modifié le document entre-temps.
    await expect(data.update(item, { key: page.rowKeys[0]!, original, document })).rejects.toMatchObject({ code: 'conflict' });
  });

  it('ajoute et supprime', async () => {
    await data.insert(item, { document: '{"label":"neuf","ref":{"$oid":"0123456789abcdef01234567"}}' });
    expect((await collection.findOne({ label: 'neuf' }))!.ref).toBeInstanceOf(ObjectId);
    const page = await data.browse(item, { ...all, filters: [{ column: 'label', op: 'eq', value: 'neuf' }] });
    await data.remove(item, page.rowKeys[0]!);
    await expect(data.remove(item, page.rowKeys[0]!)).rejects.toMatchObject({ code: 'row_not_found' });
    await expect(data.insert(item, { document: '[1]' })).rejects.toMatchObject({ code: 'invalid_document' });
    await expect(data.insert(item, { document: '{oups' })).rejects.toMatchObject({ code: 'invalid_document' });
  });
});
