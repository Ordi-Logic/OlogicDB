import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import mssql from 'mssql';
import mysql from 'mysql2/promise';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { compareSchemas } from '@ologicdb/shared';
import { createAdapter, diffScript, type ConnectionConfig } from '../src';

const IT = !!process.env.OLOGICDB_IT;
const PASSWORD = 'Test_pass_123';
const base = { host: '127.0.0.1', password: PASSWORD, database: '', file: '', tls: false, tlsVerify: true, srv: false };
const tmp = mkdtempSync(path.join(tmpdir(), 'ologicdb-compare-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

type SqlEngine = 'sqlite' | 'postgres' | 'mysql' | 'mariadb' | 'mssql';

/** La cible a une table en retard d'une colonne, une colonne en trop et un défaut différent. */
const OLD = ["create table customer (id int primary key, email varchar(120) not null, obsolete int, score int default 1)"];

const COMMON = [
  "create table customer (id int primary key, email varchar(120) not null, score int default 2, label varchar(40) default 'l''été', created timestamp default current_timestamp)",
  'create unique index ux_email on customer (email)',
  'create view v_customer as select id from customer',
];
const invoice = (id: string) =>
  `create table invoice (id ${id}, customer_id int not null, parent_id int, amount decimal(10,2) not null default 0, constraint fk_customer foreign key (customer_id) references customer(id), constraint fk_parent foreign key (parent_id) references invoice(id))`;
const INDEX = 'create index ix_invoice on invoice (customer_id, amount)';

const DDL: Record<SqlEngine, string[]> = {
  sqlite: [...COMMON, invoice('integer primary key'), INDEX],
  postgres: [...COMMON, invoice('serial primary key'), INDEX, 'create schema archive', 'create table archive.note (id int generated always as identity primary key, body text default \'x\'::text)'],
  mysql: [...COMMON, invoice('int auto_increment primary key'), INDEX],
  mariadb: [...COMMON, invoice('int auto_increment primary key'), INDEX],
  mssql: [
    ...COMMON.map((s) => s.replace('created timestamp', 'created datetime2')),
    invoice('int identity(1,1) primary key'),
    INDEX,
    'create schema archive',
    'create table archive.note (id int identity(1,1) primary key, body nvarchar(20) default N\'x\')',
  ],
};

const PORTS = { mysql: 53306, mariadb: 53307 };

async function seed(engine: SqlEngine, database: string, statements: string[]): Promise<ConnectionConfig> {
  if (engine === 'sqlite') {
    const file = path.join(tmp, `${database}.db`);
    const db = new Database(file);
    for (const sql of statements) db.exec(sql);
    db.close();
    return { ...base, engine, username: '', file };
  }
  if (engine === 'postgres') {
    const options = { host: '127.0.0.1', port: 55432, user: 'postgres', password: PASSWORD };
    const admin = new pg.Client(options);
    await admin.connect();
    await admin.query(`drop database if exists ${database}`);
    await admin.query(`create database ${database}`);
    await admin.end();
    const c = new pg.Client({ ...options, database });
    await c.connect();
    for (const sql of statements) await c.query(sql);
    await c.end();
    return { ...base, engine, port: 55432, username: 'postgres' };
  }
  if (engine === 'mssql') {
    const options = { server: '127.0.0.1', port: 51433, user: 'sa', password: PASSWORD, options: { encrypt: false } };
    const admin = await new mssql.ConnectionPool(options).connect();
    await admin.request().query(`if db_id('${database}') is not null drop database ${database}`);
    await admin.request().query(`create database ${database}`);
    await admin.close();
    const c = await new mssql.ConnectionPool({ ...options, database }).connect();
    for (const sql of statements) await c.request().batch(sql);
    await c.close();
    return { ...base, engine, port: 51433, username: 'sa' };
  }
  const c = await mysql.createConnection({ host: '127.0.0.1', port: PORTS[engine], user: 'root', password: PASSWORD });
  await c.query(`drop database if exists ${database}`);
  await c.query(`create database ${database}`);
  await c.query(`use ${database}`);
  for (const sql of statements) await c.query(sql);
  await c.end();
  return { ...base, engine, port: PORTS[engine], username: 'root' };
}

/** Le script, instruction par instruction, comme un utilisateur le ferait dans l'éditeur. */
const statements = (script: string) =>
  script.split('\n').filter((l) => !l.startsWith('--')).join('\n').split(/;\n/).map((s) => s.trim()).filter(Boolean);

describe.each(Object.keys(DDL) as SqlEngine[])('comparaison %s', (engine) => {
  it.runIf(IT || engine === 'sqlite')('le script proposé crée tout ce qui manque à la cible', async () => {
    const source = createAdapter(await seed(engine, 'diff_source', DDL[engine]));
    const target = createAdapter(await seed(engine, 'diff_target', OLD));
    const database = (name: string) => (engine === 'sqlite' ? 'main' : name);
    const read = async () =>
      compareSchemas(engine, await source.schema!(database('diff_source')), await target.schema!(database('diff_target')));

    expect(compareSchemas(engine, await source.schema!(database('diff_source')), await source.schema!(database('diff_source')))).toEqual([]);

    const before = await read();
    expect(before).toContainEqual(expect.objectContaining({ kind: 'table', status: 'missing', table: 'invoice' }));
    expect(before).toContainEqual(expect.objectContaining({ kind: 'column', status: 'missing', name: 'created' }));
    expect(before).toContainEqual(expect.objectContaining({ kind: 'column', status: 'extra', name: 'obsolete' }));
    expect(before).toContainEqual(expect.objectContaining({ kind: 'column', status: 'changed', name: 'score' }));

    for (const sql of statements(diffScript(engine, before, 'fr'))) {
      await target.runQuery(database('diff_target'), sql, { maxRows: 10 });
    }

    const after = (await read()).filter((d) => d.status === 'missing' && d.kind !== 'view');
    expect(after).toEqual([]);
    expect((await read()).filter((d) => d.status === 'changed').map((d) => d.name)).toEqual(['score']);
  });
});
