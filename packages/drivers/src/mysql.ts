import mysql from 'mysql2/promise';
import type { ColumnInfo, KeyInfo } from '@ologicdb/shared';
import { groupBy } from './group';
import { NotFoundError, TIMEOUT_MS, type Adapter, type ConnectionConfig } from './types';

/** MySQL et MariaDB. */
export function mysqlAdapter(config: ConnectionConfig): Adapter {
  async function run<T>(fn: (q: <R>(sql: string, params?: string[]) => Promise<R[]>) => Promise<T>): Promise<T> {
    const conn = await mysql.createConnection({
      host: config.host,
      port: config.port ?? 3306,
      user: config.username,
      password: config.password,
      ssl: config.tls ? { rejectUnauthorized: config.tlsVerify } : undefined,
      connectTimeout: TIMEOUT_MS,
    });
    conn.on('error', () => {});
    try {
      return await fn(async <R>(sql: string, params: string[] = []) => {
        const [rows] = await conn.query({ sql, values: params, timeout: TIMEOUT_MS });
        return rows as R[];
      });
    } finally {
      await conn.end().catch(() => conn.destroy());
    }
  }

  return {
    test: () => run(async (q) => (await q<{ v: string }>('select version() as v'))[0]!.v),

    listDatabases: () =>
      run(async (q) =>
        (await q<{ n: string }>('select schema_name as n from information_schema.schemata order by 1')).map((r) => r.n),
      ),

    listObjects: (database) =>
      run((q) =>
        q(
          `select table_name as name, if(table_type like '%VIEW', 'view', 'table') as kind
             from information_schema.tables where table_schema = ? order by 1`,
          [database],
        ),
      ),

    describe: ({ database, name }) =>
      run(async (q) => {
        const raw = await q<{ name: string; type: string; nullable: string; def: string | null; k: string }>(
          `select column_name as name, column_type as type, is_nullable as nullable, column_default as def, column_key as k
             from information_schema.columns where table_schema = ? and table_name = ? order by ordinal_position`,
          [database, name],
        );
        if (!raw.length) throw new NotFoundError(name);
        const columns: ColumnInfo[] = raw.map((c) => ({
          name: c.name,
          type: c.type,
          nullable: c.nullable === 'YES',
          // MariaDB renvoie le texte 'NULL' pour l'absence de valeur par défaut.
          default: config.engine === 'mariadb' && c.def === 'NULL' ? null : c.def,
          primaryKey: c.k === 'PRI',
        }));

        const stats = await q<{ name: string; col: string | null; nonUnique: number }>(
          `select index_name as name, column_name as col, non_unique as nonUnique
             from information_schema.statistics where table_schema = ? and table_name = ? order by index_name, seq_in_index`,
          [database, name],
        );
        const indexes = groupBy(
          stats,
          (r) => r.name,
          (r) => ({ name: r.name, columns: [] as string[], unique: !Number(r.nonUnique), primary: r.name === 'PRIMARY' }),
          (acc, r) => acc.columns.push(r.col ?? '(expression)'),
        );

        const usage = await q<{ name: string; type: string; col: string; refTable: string | null; refColumn: string | null }>(
          `select tc.constraint_name as name, tc.constraint_type as type, k.column_name as col,
                  k.referenced_table_name as refTable, k.referenced_column_name as refColumn
             from information_schema.table_constraints tc
             join information_schema.key_column_usage k
               on k.constraint_schema = tc.constraint_schema and k.constraint_name = tc.constraint_name
              and k.table_schema = tc.table_schema and k.table_name = tc.table_name
            where tc.table_schema = ? and tc.table_name = ? order by 1, k.ordinal_position`,
          [database, name],
        );
        const kinds: Record<string, KeyInfo['kind']> = { 'PRIMARY KEY': 'primary', 'FOREIGN KEY': 'foreign', UNIQUE: 'unique' };
        const keys = groupBy<(typeof usage)[number], KeyInfo>(
          usage,
          (r) => `${r.type}/${r.name}`,
          (r) => ({
            name: r.name,
            kind: kinds[r.type] ?? 'check',
            columns: [],
            ...(r.refTable ? { refTable: r.refTable, refColumns: [] } : {}),
          }),
          (acc, r) => {
            acc.columns.push(r.col);
            if (r.refColumn) acc.refColumns?.push(r.refColumn);
          },
        );
        return { columns, indexes, keys };
      }),
  };
}
