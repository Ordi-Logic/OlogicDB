import Database from 'better-sqlite3';
import type { ColumnInfo, KeyInfo } from '@ologicdb/shared';
import { NotFoundError, type Adapter, type ConnectionConfig } from './types';

export function sqlite(config: ConnectionConfig): Adapter {
  async function run<T>(fn: (q: <R>(sql: string, ...params: string[]) => R[]) => T): Promise<T> {
    const db = new Database(config.file, { readonly: true, fileMustExist: true });
    try {
      return fn(<R>(sql: string, ...params: string[]) => db.prepare(sql).all(...params) as R[]);
    } finally {
      db.close();
    }
  }

  return {
    test: () => run((q) => {
      q('select count(*) from sqlite_schema'); // échoue si le fichier n'est pas une base SQLite
      return q<{ v: string }>('select sqlite_version() as v')[0]!.v;
    }),

    listDatabases: async () => ['main'],

    listObjects: () =>
      run((q) =>
        q("select name, type as kind from sqlite_schema where type in ('table','view') and name not like 'sqlite\\_%' escape '\\' order by 1"),
      ),

    describe: ({ name }) =>
      run((q) => {
        const raw = q<{ name: string; type: string; notnull: number; dflt_value: string | null; pk: number; hidden: number }>(
          'select * from pragma_table_xinfo(?)', name,
        ).filter((c) => c.hidden !== 1);
        if (!raw.length) throw new NotFoundError(name);
        const columns: ColumnInfo[] = raw.map((c) => ({
          name: c.name, type: c.type, nullable: !c.notnull, default: c.dflt_value, primaryKey: c.pk > 0,
        }));

        const indexes = q<{ name: string; unique: number; origin: string }>('select * from pragma_index_list(?)', name).map((i) => ({
          name: i.name,
          unique: !!i.unique,
          primary: i.origin === 'pk',
          columns: q<{ name: string | null }>('select name from pragma_index_info(?) order by seqno', i.name).map((c) => c.name ?? '(expression)'),
        }));

        const keys: KeyInfo[] = [];
        const pk = raw.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk);
        if (pk.length) keys.push({ name: 'primary', kind: 'primary', columns: pk.map((c) => c.name) });
        const fks = q<{ id: number; table: string; from: string; to: string | null }>('select * from pragma_foreign_key_list(?) order by id, seq', name);
        for (const id of new Set(fks.map((f) => f.id))) {
          const parts = fks.filter((f) => f.id === id);
          keys.push({
            name: `fk_${id}`, kind: 'foreign', columns: parts.map((f) => f.from),
            refTable: parts[0]!.table, refColumns: parts.flatMap((f) => (f.to ? [f.to] : [])),
          });
        }
        return { columns, indexes, keys };
      }),
  };
}
