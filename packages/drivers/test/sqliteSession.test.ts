import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, describe, expect, it } from 'vitest';
import { sqliteSession } from '../src/sqliteSession';

const dir = mkdtempSync(path.join(tmpdir(), 'ologicdb-session-'));
const file = path.join(dir, 'base.db');
new Database(file).exec('create table t (id integer primary key, big integer, bin blob)').close();
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const target = { file, readonly: false, timeoutMs: 10_000 };
/** Ne finit pas d'elle-même : tout est calculé avant la première ligne. */
const endless = 'with recursive c(n) as (select 1 union all select n + 1 from c) select count(*) from c';

describe('session SQLite hors du serveur', () => {
  it('rend les grands entiers et les binaires tels quels', async () => {
    const rows = await sqliteSession(target, async (exec) => {
      await exec('insert into t (big, bin) values (?, ?)', ['9223372036854775807', null]);
      await exec("update t set bin = x'00ff'");
      return (await exec('select big, bin from t')).rows;
    });
    expect(rows[0]!.big).toBe(9223372036854775807n);
    expect(Buffer.isBuffer(rows[0]!.bin)).toBe(true);
    expect([...(rows[0]!.bin as Buffer)]).toEqual([0, 255]);
  });

  it('laisse le serveur répondre, et s’arrête au délai', async () => {
    let ticks = 0;
    const timer = setInterval(() => ticks++, 20);
    await expect(sqliteSession({ ...target, timeoutMs: 1000 }, (exec) => exec(endless))).rejects.toThrow('Query timeout');
    clearInterval(timer);
    expect(ticks).toBeGreaterThan(20);
  });

  it('s’arrête à l’abandon', async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 200);
    await expect(sqliteSession({ ...target, signal: controller.signal }, (exec) => exec(endless))).rejects.toMatchObject({ code: 'cancelled' });
  });

  it('annule la transaction d’un processus tué', async () => {
    await expect(
      sqliteSession({ ...target, timeoutMs: 1000 }, async (exec) => {
        await exec('begin');
        await exec('delete from t');
        await exec(endless);
      }),
    ).rejects.toThrow('Query timeout');
    const [count] = await sqliteSession(target, async (exec) => (await exec('select count(*) as n from t')).rows);
    expect(count!.n).toBe(1n);
  });

  it('réutilise le processus d’une session à l’autre', async () => {
    await sqliteSession(target, (exec) => exec('select 1'));
    const started = performance.now();
    for (let i = 0; i < 20; i++) await sqliteSession(target, (exec) => exec('select 1'));
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('rapporte l’erreur de SQLite', async () => {
    await expect(sqliteSession(target, (exec) => exec('select * from absente'))).rejects.toThrow('no such table');
  });
});
