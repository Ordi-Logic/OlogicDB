import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import mssql from 'mssql';
import mysql from 'mysql2/promise';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PlanNode } from '@ologicdb/shared';
import { createAdapter, type ConnectionConfig } from '../src';
import { mssqlPlan, oraclePlan } from '../src/plan';
import { ORACLE, oracleSchema, quoted } from './oracle';

const IT = !!process.env.OLOGICDB_IT;
const PASSWORD = 'Test_pass_123';
const base = { host: '127.0.0.1', password: PASSWORD, database: '', file: '', tls: false, tlsVerify: true, srv: false };
const tmp = mkdtempSync(path.join(tmpdir(), 'ologicdb-explain-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const DDL = ['create table item (id int primary key, label varchar(40))', "insert into item values (1, 'a'), (2, 'b')"];

const targets: { engine: string; config: ConnectionConfig; database: string; seed: () => Promise<void> }[] = [
  {
    engine: 'sqlite',
    config: { ...base, engine: 'sqlite', username: '', file: path.join(tmp, 'plan.db') },
    database: 'main',
    seed: async () => {
      const db = new Database(path.join(tmp, 'plan.db'));
      for (const sql of DDL) db.exec(sql);
      db.close();
    },
  },
  {
    engine: 'postgres',
    config: { ...base, engine: 'postgres', port: 55432, username: 'postgres' },
    database: 'plans',
    seed: async () => {
      const options = { host: '127.0.0.1', port: 55432, user: 'postgres', password: PASSWORD };
      const admin = new pg.Client(options);
      await admin.connect();
      await admin.query('drop database if exists plans');
      await admin.query('create database plans');
      await admin.end();
      const c = new pg.Client({ ...options, database: 'plans' });
      await c.connect();
      for (const sql of DDL) await c.query(sql);
      await c.end();
    },
  },
  ...([['mysql', 53306], ['mariadb', 53307]] as const).map(([engine, port]) => ({
    engine,
    config: { ...base, engine, port, username: 'root' },
    database: 'plans',
    seed: async () => {
      const c = await mysql.createConnection({ host: '127.0.0.1', port, user: 'root', password: PASSWORD });
      await c.query('drop database if exists plans');
      await c.query('create database plans');
      await c.query('use plans');
      for (const sql of DDL) await c.query(sql);
      await c.end();
    },
  })),
  {
    engine: 'mssql',
    config: { ...base, engine: 'mssql', port: 51433, username: 'sa' },
    database: 'plans',
    seed: async () => {
      const options = { server: '127.0.0.1', port: 51433, user: 'sa', password: PASSWORD, options: { encrypt: false } };
      const admin = await new mssql.ConnectionPool(options).connect();
      await admin.request().query("if db_id('plans') is not null drop database plans");
      await admin.request().query('create database plans');
      await admin.close();
      const c = await new mssql.ConnectionPool({ ...options, database: 'plans' }).connect();
      for (const sql of DDL) await c.request().batch(sql);
      await c.close();
    },
  },
  {
    engine: 'oracle',
    config: ORACLE,
    database: 'PLANS',
    // `values (…), (…)` : admis par le serveur de test (23ai).
    seed: () => oracleSchema(['PLANS'], DDL.map((s) => quoted(s, ['item', 'id', 'label']))),
  },
];

const flat = (nodes: PlanNode[]): PlanNode[] => nodes.flatMap((n) => [n, ...flat(n.children)]);

describe.each(targets)('plan $engine', ({ engine, config, database, seed }) => {
  const enabled = IT || engine === 'sqlite';
  const sql = (text: string) => (engine === 'oracle' ? quoted(text, ['item', 'id', 'label']) : text);
  const adapter = createAdapter(config);
  beforeAll(async () => {
    if (enabled) await seed();
  });
  const count = async () => (await adapter.count({ database, ...(engine === 'mssql' ? { schema: 'dbo' } : {}), name: 'item' }, []));

  it.runIf(enabled)('signale un parcours complet', async () => {
    const plan = await adapter.explain!(database, sql("-- commentaire\nselect * from item where label = 'a';"));
    expect(flat(plan.nodes).some((n) => n.fullScan)).toBe(true);
    expect(plan.raw).toContain('item');
  });

  it.runIf(enabled)('n’exécute rien', async () => {
    await adapter.explain!(database, sql('delete from item where id = 1'));
    await adapter.explain!(database, sql("insert into item values (3, 'c')"));
    await adapter.explain!(database, sql("update item set label = 'z'"));
    for (const text of [
      'select 1; delete from item',
      'select 1\ndelete from item',
      'select 1; set showplan_xml off; delete from item',
      'analyze delete from item',
      'drop table item',
    ]) {
      // Refusé ou seulement planifié : jamais exécuté.
      await adapter.explain!(database, sql(text)).catch(() => {});
      expect(await count(), text).toBe(2);
    }
  });
});

describe('plan SQL Server', () => {
  it('lit les opérations imbriquées du XML', () => {
    const nodes = mssqlPlan(
      '<ShowPlanXML><RelOp PhysicalOp="Nested Loops" EstimateRows="2"><RelOp PhysicalOp="Clustered Index Scan"><IndexScan><Object Table="[item]" Index="[pk]"/></IndexScan></RelOp></RelOp></ShowPlanXML>',
    );
    expect(nodes).toEqual([
      { operation: 'Nested Loops', rows: 2, fullScan: false, children: [{ operation: 'Clustered Index Scan', table: 'item', index: 'pk', fullScan: true, children: [] }] },
    ]);
  });
});

describe('plan Oracle', () => {
  it('reconstruit l’arbre et signale les parcours complets', () => {
    const step = (id: number, parent: number | null, operation: string, options: string | null, object: string | null) =>
      ({ id, parent, operation, options, object, type: operation === 'INDEX' ? 'INDEX' : null, rows: null, cost: null });
    const [root] = oraclePlan([
      step(0, null, 'SELECT STATEMENT', null, null),
      step(1, 0, 'NESTED LOOPS', null, null),
      step(2, 1, 'TABLE ACCESS', 'FULL', 'item'),
      step(3, 1, 'INDEX', 'FAST FULL SCAN', 'ix'),
      step(4, 1, 'INDEX', 'UNIQUE SCAN', 'pk'),
    ]);
    expect(flat([root!]).map((n) => [n.operation, n.table ?? n.index, n.fullScan])).toEqual([
      ['SELECT STATEMENT', undefined, false],
      ['NESTED LOOPS', undefined, false],
      ['TABLE ACCESS FULL', 'item', true],
      ['INDEX FAST FULL SCAN', 'ix', true],
      ['INDEX UNIQUE SCAN', 'pk', false],
    ]);
  });
});
