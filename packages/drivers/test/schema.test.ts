import { describe, expect, it } from 'vitest';
import { createAdapter, type ConnectionConfig } from '../src';

const IT = !!process.env.OLOGICDB_IT;
const base = { host: '127.0.0.1', password: 'Test_pass_123', database: '', file: '', username: 'root', tls: false, tlsVerify: true, srv: false };

describe.runIf(IT).each([
  { engine: 'mysql' as const, port: 53306 },
  { engine: 'mariadb' as const, port: 53307 },
])('catalogue $engine', (target) => {
  const db = createAdapter({ ...base, ...target } satisfies ConnectionConfig);

  it('ne mélange pas deux tables qui ne diffèrent que par la casse', async () => {
    const run = (database: string, sql: string) => db.runQuery(database, sql, { maxRows: 1 });
    await run('mysql', 'create database if not exists casetest');
    await run('casetest', 'drop table if exists parent, `Parent`');
    await run('casetest', 'create table parent (a int, b int, primary key (a, b))');
    await run('casetest', 'create table `Parent` (id int primary key)');

    const ref = (name: string) => ({ database: 'casetest', name });
    const primary = async (name: string) => (await db.describe(ref(name))).keys.map((k) => k.columns);
    expect(await primary('parent')).toEqual([['a', 'b']]);
    expect(await primary('Parent')).toEqual([['id']]);

    // La structure de toute la base dit la même chose que chaque table.
    const { tables } = await db.schema!('casetest');
    for (const { name, ...found } of tables) expect(found).toEqual(await db.describe(ref(name)));
  });
});
