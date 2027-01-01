import { describe, expect, it } from 'vitest';
import { createAdapter, type ConnectionConfig } from '../src';
import { closeSqlPools, drainServer, reuse } from '../src/pool';

const IT = !!process.env.OLOGICDB_IT;
const PASSWORD = 'Test_pass_123';
const base = { host: '127.0.0.1', password: PASSWORD, database: '', file: '', username: '', tls: false, tlsVerify: true, srv: false };

describe('pool', () => {
  const config: ConnectionConfig = { ...base, engine: 'postgres', host: 'factice' };
  function fake() {
    let opened = 0;
    const closed: number[] = [];
    const dead = new Set<number>();
    const lifecycle = {
      open: async () => ++opened,
      alive: async (n: number) => {
        if (dead.has(n)) throw new Error('fermée');
      },
      close: async (n: number) => void closed.push(n),
    };
    const use = (database = 'a', fn: (n: number) => Promise<unknown> = async (n) => n) => reuse(config, database, lifecycle, fn);
    return { use, closed, dead };
  }

  it('réutilise la connexion d’une même base, jamais d’une autre', async () => {
    await closeSqlPools();
    const { use } = fake();
    expect([await use(), await use(), await use('b')]).toEqual([1, 1, 2]);
    await closeSqlPools();
  });

  it('jette la connexion après une erreur ou une coupure', async () => {
    const { use, closed, dead } = fake();
    await expect(use('a', async () => Promise.reject(new Error('échec')))).rejects.toThrow('échec');
    expect(await use()).toBe(2);
    dead.add(2);
    expect(await use()).toBe(3);
    expect(closed).toEqual([1, 2]);
    await closeSqlPools();
  });

  it('ne garde pas une connexion en usage pendant un vidage', async () => {
    const { use, closed } = fake();
    await use('a', () => drainServer(config));
    expect(closed).toEqual([1]);
  });

  it('borne le nombre de connexions en attente par serveur', async () => {
    const { use, closed } = fake();
    for (let i = 0; i < 10; i++) await use(`base${i}`);
    expect(closed).toEqual([1, 2]);
    await closeSqlPools();
  });
});

const targets: { engine: 'postgres' | 'mysql' | 'mariadb' | 'mssql' | 'oracle'; config: ConnectionConfig; server: string; database: string }[] = [
  { engine: 'postgres', config: { ...base, engine: 'postgres', port: 55432, username: 'postgres' }, server: 'postgres', database: 'pooltest' },
  { engine: 'mysql', config: { ...base, engine: 'mysql', port: 53306, username: 'root' }, server: 'mysql', database: 'pooltest' },
  { engine: 'mariadb', config: { ...base, engine: 'mariadb', port: 53307, username: 'root' }, server: 'mysql', database: 'pooltest' },
  { engine: 'mssql', config: { ...base, engine: 'mssql', port: 51433, username: 'sa' }, server: 'master', database: 'pooltest' },
  { engine: 'oracle', config: { ...base, engine: 'oracle', port: 51521, username: 'system', database: 'FREEPDB1' }, server: '', database: 'POOLTEST' },
];

describe.runIf(IT).each(targets)('supprimer une base déjà parcourue : $engine', ({ config, server, database }) => {
  it('n’est pas bloqué par les connexions en attente', { timeout: 60_000 }, async () => {
    const db = createAdapter(config);
    const run = async (op: Parameters<typeof db.planAdmin>[1], where = server) => (await db.planAdmin(where, op)).execute();
    await run({ kind: 'dropDatabase', name: database }).catch(() => {});
    await run({ kind: 'createDatabase', name: database });
    await db.listObjects(database);
    await run({ kind: 'dropDatabase', name: database });
    expect(await db.listDatabases()).not.toContain(database);
  });
});
