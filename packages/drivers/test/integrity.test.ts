import type { Db } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { removeChunks } from '../src/mongodb/gridfs';
import { sqlBuild } from '../src/builder';
import { inTransaction, sqlData, type Exec, type Sql } from '../src/sql';

/** Moteur factice : il retient les instructions et annonce `affected` lignes touchées. */
function fake(affected: number) {
  const statements: string[] = [];
  const exec: Exec = async (sql) => {
    statements.push(sql.split(' ')[0]!);
    return { rows: [], affected: /^(update|delete)/.test(sql) ? affected : 0 };
  };
  const session: Sql['session'] = (_database, _write, fn) => fn(exec);
  const source = {
    dialect: {
      quote: (id: string) => id, param: () => '?', table: () => 't', select: undefined, paginate: () => '',
    } as unknown as Sql['dialect'],
    session,
    transaction: inTransaction(session),
    describe: async () => ({
      columns: [{ name: 'id', type: 'int', nullable: false, default: null, primaryKey: true }],
      indexes: [],
      keys: [{ name: 'pk', kind: 'primary' as const, columns: ['id'] }],
    }),
  };
  return { source, statements };
}
const ref = { database: 'db', name: 't' };

describe('écriture d’une ligne', () => {
  it.each([
    [1, undefined, 'commit'],
    [0, 'row_not_found', 'rollback'],
    [2, 'not_editable', 'rollback'],
  ])('%i ligne(s) touchée(s)', async (affected, error, end) => {
    const { source, statements } = fake(affected);
    const done = sqlData(source).remove(ref, { id: 1 });
    if (error) await expect(done).rejects.toMatchObject({ code: error });
    else await done;
    expect(statements).toEqual(['begin', 'delete', end]);
  });
});

describe('constructeur', () => {
  const spec = { from: { name: 't' }, joins: [], columns: [], filters: [], sort: [], limit: 10 };

  it('passe par la session interruptible et ne lance rien après l’abandon', async () => {
    const { source, statements } = fake(0);
    const controller = new AbortController();
    controller.abort();
    let used = false;
    const interruptible: Sql['interruptible'] = (database, _signal, fn) => {
      used = true;
      return source.session(database, false, fn);
    };
    await expect(sqlBuild({ ...source, interruptible }, 'db', spec, controller.signal)).rejects.toMatchObject({ code: 'cancelled' });
    expect(used).toBe(true);
    expect(statements).toEqual([]);
  });
});

describe('morceaux GridFS', () => {
  it('garde ceux d’un fichier resté en place', async () => {
    let filter: unknown;
    const db = {
      collection: (name: string) => ({
        find: () => ({ toArray: async () => (name === 'fs.files' ? [{ _id: 2 }] : []) }),
        deleteMany: async (f: unknown) => void (filter = f),
      }),
    } as unknown as Db;
    await removeChunks(db, 'fs.files', [1, 2]);
    expect(filter).toEqual({ files_id: { $in: [1, 2], $nin: [2] } });
  });
});
