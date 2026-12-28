import Database from 'better-sqlite3';
import { sqlBuilder } from './builder';
import { queryTimeout, toTables } from './run';
import { runSqlite } from './sqliteRun';
import type { ColumnInfo, IndexInfo, KeyInfo, ObjectDescription } from '@ologicdb/shared';
import { sqlAdmin } from './adminSql';
import { explainable, sqlitePlan } from './plan';
import { sqliteBackup } from './sqlBackup';
import { readSchema, type CatalogObject } from './schema';
import { inTransaction, sqlData, sqlImport, type Dialect, type Exec, type Param } from './sql';
import { DataError, NotFoundError, type Adapter, type ConnectionConfig, type ObjectRef } from './types';

const quote = (id: string) => `"${id.replaceAll('"', '""')}"`;

const dialect: Dialect = {
  quote,
  param: () => '?',
  table: ({ name }) => quote(name),
  like: (column, param) => `${column} like ${param} escape '\\'`,
  likeSpecials: /[\\%_]/g,
  // Entiers lus en bigint pour ne pas perdre les grandes valeurs.
  decode: (value) => {
    if (typeof value !== 'bigint') return value as string | number | Buffer;
    return Number.isSafeInteger(Number(value)) ? Number(value) : value.toString();
  },
  paginate: (order, limit, offset) => `${order && ` order by ${order}`} limit ${limit} offset ${offset}`,
  insertDefaults: (table) => `insert into ${table} default values`,
};

async function describeWith(exec: Exec, { name }: ObjectRef): Promise<ObjectDescription> {
  // Les entiers du catalogue arrivent en bigint.
  const q = async <R>(sql: string, params: Param[] = []) =>
    (await exec(sql, params)).rows.map((row) =>
      Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeof v === 'bigint' ? Number(v) : v])),
    ) as R[];
  const raw = (await q<{ name: string; type: string; notnull: number; dflt_value: string | null; pk: number; hidden: number }>(
    'select * from pragma_table_xinfo(?)', [name],
  )).filter((c) => c.hidden !== 1);
  if (!raw.length) throw new NotFoundError(name);
  const columns: ColumnInfo[] = raw.map((c) => ({
    name: c.name, type: c.type, nullable: !c.notnull, default: c.dflt_value, primaryKey: c.pk > 0,
    // Le catalogue retire les parenthèses d'une expression, que SQLite exige à la création.
    ...(c.dflt_value && !/^('.*'|[+-]?[\d.]+|null|true|false|current_\w+)$/is.test(c.dflt_value) ? { defaultSql: `(${c.dflt_value})` } : {}),
  }));

  const list = await q<{ name: string; unique: number; origin: string }>('select * from pragma_index_list(?)', [name]);
  const indexes: IndexInfo[] = [];
  for (const i of list) {
    const parts = await q<{ name: string | null }>('select name from pragma_index_info(?) order by seqno', [i.name]);
    indexes.push({ name: i.name, unique: !!i.unique, primary: i.origin === 'pk', columns: parts.map((c) => c.name ?? '(expression)') });
  }

  const keys: KeyInfo[] = [];
  const pk = raw.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk);
  if (pk.length) keys.push({ name: 'primary', kind: 'primary', columns: pk.map((c) => c.name) });
  // Contraintes d'unicité : elles peuvent identifier une ligne quand il n'y a pas de clé primaire.
  for (const i of list.filter((i) => i.origin === 'u')) {
    keys.push({ name: i.name, kind: 'unique', columns: indexes.find((x) => x.name === i.name)!.columns });
  }
  const fks = await q<{ id: number; table: string; from: string; to: string | null }>('select * from pragma_foreign_key_list(?) order by id, seq', [name]);
  for (const id of new Set(fks.map((f) => f.id))) {
    const parts = fks.filter((f) => f.id === id);
    keys.push({
      name: `fk_${id}`, kind: 'foreign', columns: parts.map((f) => f.from),
      refTable: parts[0]!.table, refColumns: parts.flatMap((f) => (f.to ? [f.to] : [])),
    });
  }
  return { columns, indexes, keys };
}

export function sqlite(config: ConnectionConfig): Adapter {
  async function session<T>(_database: string, write: boolean, fn: (exec: Exec) => Promise<T>): Promise<T> {
    const db = new Database(config.file, { readonly: !write || !!config.readOnly, fileMustExist: true });
    try {
      return await fn(async (sql, params = []) => {
        const statement = db.prepare(sql).safeIntegers(true);
        // SQLite ne connaît pas le type booléen.
        const bound = params.map((p) => (typeof p === 'boolean' ? Number(p) : p));
        return statement.reader
          ? { rows: statement.all(...bound) as Record<string, unknown>[], affected: 0 }
          : { rows: [], affected: statement.run(...bound).changes };
      });
    } finally {
      db.close();
    }
  }

  function run<T>(fn: (q: <R>(sql: string) => Promise<R[]>) => Promise<T>) {
    return session('main', false, (exec) => fn(async <R>(sql: string) => (await exec(sql)).rows as R[]));
  }

  const source = { dialect, session, transaction: inTransaction(session), describe: describeWith };

  const admin = sqlAdmin({
    engine: 'sqlite',
    query: <R>(database: string, text: string, params: Param[] = []) =>
      session(database, false, async (exec) => (await exec(text, params)).rows as R[]),
    // prepare() n'admet qu'une instruction : une définition de vue ne peut pas en enchaîner d'autres.
    run: (database, statements) =>
      inTransaction(session)(database, async (exec) => {
        for (const statement of statements) await exec(statement);
      }),
  });

  return {
    ...sqlData(source),
    ...sqlBuilder(source),
    planAdmin: admin,
    importRows: sqlImport(source),
    listUsers: async () => {
      throw new DataError('unsupported_operation');
    },

    runQuery: (_database, text, { maxRows, signal }) =>
      runSqlite({ file: config.file, readonly: !!config.readOnly, sql: text, maxRows }, queryTimeout(config), signal),

    schema: (database) =>
      session('main', false, async (exec) => {
        const { rows } = await exec(
          "select name as n, type = 'view' as view from sqlite_schema where type in ('table','view') and name not like 'sqlite\\_%' escape '\\' order by 1",
        );
        return readSchema(rows as unknown as CatalogObject[], (ref) => describeWith(exec, { database, ...ref }));
      }),

    backup: sqliteBackup(config),

    async explain(_database, text, signal) {
      const statement = `explain query plan ${explainable(text)}`;
      // Ouvert sans droit d'écriture ; `prepare` refuse plusieurs instructions.
      const [set] = await runSqlite({ file: config.file, readonly: true, sql: statement, maxRows: 1000 }, queryTimeout(config), signal);
      const rows = set!.rows as unknown[][];
      return { nodes: sqlitePlan(rows), raw: rows.map((r) => r.join('|')).join('\n') };
    },

    // Les tailles par table demandent une extension absente : seules les lignes sont comptées.
    tableStats: () =>
      session('main', false, async (exec) => {
        const { rows: objects } = await exec(
          "select name, type from sqlite_schema where type in ('table','view') and name not like 'sqlite\\_%' escape '\\' order by 1",
        );
        const stats = [];
        for (const { name, type } of objects as { name: string; type: 'table' | 'view' }[]) {
          // Une table virtuelle dont le module manque ne doit pas cacher les autres.
          const count = type === 'table'
            ? await exec(`select count(*) as n from "${name.replaceAll('"', '""')}"`).then((r) => Number(r.rows[0]!.n), () => null)
            : null;
          stats.push({ name, kind: type, rows: count, size: null, indexSize: null });
        }
        return stats;
      }),

    // Objet par objet : une vue cassée (table disparue) ne doit pas cacher tout le schéma.
    listColumns: () =>
      session('main', false, async (exec) => {
        const { rows: objects } = await exec(
          "select name from sqlite_schema where type in ('table','view') and name not like 'sqlite\\_%' escape '\\' order by 1",
        );
        const columns: { t: string; c: string; y: string }[] = [];
        for (const { name } of objects as { name: string }[]) {
          if (columns.length >= 20_000) break;
          try {
            const { rows } = await exec('select name as c, type as y from pragma_table_info(?)', [name]);
            columns.push(...(rows as { c: string; y: string }[]).map((r) => ({ t: name, ...r })));
          } catch {
            // Illisible : absent de la liste, comme il le serait d'une requête.
          }
        }
        return toTables(columns.slice(0, 20_000));
      }),

    test: () => run(async (q) => {
      await q('select count(*) from sqlite_schema'); // échoue si le fichier n'est pas une base SQLite
      return (await q<{ v: string }>('select sqlite_version() as v'))[0]!.v;
    }),

    listDatabases: async () => ['main'],

    listObjects: () =>
      run((q) =>
        q("select name, type as kind from sqlite_schema where type in ('table','view') and name not like 'sqlite\\_%' escape '\\' order by 1"),
      ),

    describe: (ref) => session(ref.database, false, (exec) => describeWith(exec, ref)),
  };
}
