import { describe, expect, it } from 'vitest';
import { createAdapter, type ConnectionConfig, type RawValue } from '../src';
import { ORACLE, oracleSchema } from './oracle';

const IT = !!process.env.OLOGICDB_IT;
const base = { host: '127.0.0.1', password: 'Test_pass_123', database: '', file: '', username: '', tls: false, tlsVerify: true, srv: false };
const ROWS = 2500;
const values = (from: number) => Array.from({ length: 500 }, (_, i) => `(${from + i}, 'ligne ${from + i}')`).join(', ');
const SEED = ['create table exp_t (id int primary key, label varchar(40))', ...[0, 500, 1000, 1500, 2000].map((n) => `insert into exp_t values ${values(n)}`)];

interface Target {
  engine: string;
  config: ConnectionConfig;
  database: string;
  schema?: string;
  seed: () => Promise<void>;
}
async function run(config: ConnectionConfig, database: string, statements: string[]) {
  const db = createAdapter(config);
  for (const s of statements) await db.runQuery(database, s, { maxRows: 1 });
}
const mysql = (engine: 'mysql' | 'mariadb', port: number): Target => {
  const config: ConnectionConfig = { ...base, engine, port, username: 'root' };
  return {
    engine,
    config,
    database: 'exporttest',
    seed: async () => {
      await run(config, 'mysql', ['create database if not exists exporttest']);
      await run(config, 'exporttest', ['drop table if exists exp_t', ...SEED]);
    },
  };
};
const postgres: ConnectionConfig = { ...base, engine: 'postgres', port: 55432, username: 'postgres' };
const mssql: ConnectionConfig = { ...base, engine: 'mssql', port: 51433, username: 'sa' };

const targets: Target[] = [
  { engine: 'postgres', config: postgres, database: 'postgres', schema: 'public', seed: () => run(postgres, 'postgres', ['drop table if exists exp_t', ...SEED]) },
  mysql('mysql', 53306),
  mysql('mariadb', 53307),
  { engine: 'mssql', config: mssql, database: 'master', schema: 'dbo', seed: () => run(mssql, 'master', ['drop table if exists exp_t', ...SEED]) },
  {
    engine: 'oracle',
    config: ORACLE,
    database: 'EXPORTTEST',
    seed: () => oracleSchema(['EXPORTTEST'], SEED.map((s) => s.replace('exp_t', '"exp_t"').replace('(id int primary key, label', '("id" int primary key, "label"'))),
  },
];

describe.runIf(IT).each(targets)('export par curseur $engine', ({ config, database, schema, seed }) => {
  const db = createAdapter(config);
  const ref = { database, schema, name: 'exp_t' };
  const query = { filters: [], sort: [{ column: 'id', dir: 'desc' as const }] };
  const read = async (rows: AsyncIterable<RawValue[][]>) => {
    const all: RawValue[][] = [];
    for await (const batch of rows) all.push(...batch);
    return all;
  };

  it('rend les mêmes lignes que la lecture en une fois', { timeout: 60_000 }, async () => {
    await seed();
    const page = await db.browse(ref, { ...query, limit: ROWS, offset: 0 });
    const found = await db.export!(ref, { ...query, limit: ROWS });
    expect(found.truncated).toBe(false);
    expect(found.columns).toEqual(page.columns.map((c) => c.name));
    expect(await read(found.rows)).toEqual(page.rows);

    const cut = await db.export!(ref, { ...query, limit: 1200 });
    expect(cut.truncated).toBe(true);
    expect(await read(cut.rows)).toEqual(page.rows.slice(0, 1200));

    const none = await db.export!(ref, { filters: [{ column: 'id', op: 'eq', value: '-1' }], sort: [], limit: 10 });
    expect(await read(none.rows)).toEqual([]);
  });

  it('libère la connexion quand la lecture est abandonnée', { timeout: 60_000 }, async () => {
    for (let i = 0; i < 3; i++) {
      const found = await db.export!(ref, { ...query, limit: ROWS });
      for await (const batch of found.rows) {
        expect(batch.length).toBeGreaterThan(0);
        break;
      }
    }
    // Aucune transaction ni curseur ne doit retenir la table.
    await db.runQuery(database, config.engine === 'oracle' ? 'drop table "exp_t" purge' : 'drop table exp_t', { maxRows: 1 });
  });
});
