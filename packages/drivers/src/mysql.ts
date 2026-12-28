import mysql from 'mysql2/promise';
import { sqlBuilder } from './builder';
import { cancellable, collector, queryTimeout, toTables } from './run';
import type { ColumnInfo, KeyInfo, ObjectDescription } from '@ologicdb/shared';
import { groupBy } from './group';
import { sqlAdmin } from './adminSql';
import { inTransaction, sqlData, sqlImport, type Dialect, type Exec, type Param } from './sql';
import { NotFoundError, TIMEOUT_MS, type Adapter, type ConnectionConfig, type ObjectRef, type RawSet, type RawValue } from './types';

const quote = (id: string) => `\`${id.replaceAll('`', '``')}\``;
const BINARY = /blob|binary|^bit|geometry|point|polygon|linestring/i;

const dialect: Dialect = {
  quote,
  param: () => '?',
  table: ({ database, name }) => `${quote(database)}.${quote(name)}`,
  like: (column, param) => `${column} like ${param}`,
  likeSpecials: /[\\%_]/g,
  readOnly: (c) => BINARY.test(c.type),
  // Chaque valeur arrive en octets : texte, sauf pour les colonnes binaires et les petits entiers.
  literal: (v) => `'${v.replaceAll('\\', '\\\\').replaceAll("'", "''")}'`,
  decode: (value, c) => {
    const bytes = value as Buffer;
    if (BINARY.test(c.type)) return bytes;
    const text = bytes.toString('utf8');
    return /^(tinyint|smallint|mediumint|int)\b/.test(c.type) ? Number(text) : text;
  },
  paginate: (order, limit, offset) => `${order && ` order by ${order}`} limit ${limit} offset ${offset}`,
  insertDefaults: (table) => `insert into ${table} () values ()`,
};

function describer(engine: ConnectionConfig['engine']) {
  return async (exec: Exec, { database, name }: ObjectRef): Promise<ObjectDescription> => {
    const q = async <R>(sql: string, params: Param[] = []) => (await exec(sql, params)).rows as R[];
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
      default: engine === 'mariadb' && c.def === 'NULL' ? null : c.def,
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
  };
}

/** Types de colonne dont le jeu de caractères « binaire » désigne réellement des octets. */
const BYTE_TYPES = new Set([16, 249, 250, 251, 252, 253, 254, 255]);
const SMALL_INTEGERS = new Set([1, 2, 3, 9]);

function execute(conn: mysql.Connection, text: string, maxRows: number): Promise<RawSet[]> {
  const collect = collector(maxRows);
  const sets: RawSet[] = [];
  let fields: mysql.FieldPacket[] | undefined;
  const decode = (value: Buffer | null, i: number): RawValue => {
    if (value === null) return null;
    const field = fields![i]!;
    if (field.characterSet === 63 && BYTE_TYPES.has(field.columnType!)) return value;
    const string = value.toString('utf8');
    return SMALL_INTEGERS.has(field.columnType!) ? Number(string) : string;
  };
  return new Promise((resolve, reject) => {
    // Interface à événements : les lignes ne sont pas toutes gardées en mémoire.
    const callbackStyle = (conn as unknown as { connection: import('mysql2').Connection }).connection;
    const query = callbackStyle.query({
      sql: text,
      rowsAsArray: true,
      typeCast: (field: import('mysql2').TypeCastField) => field.buffer(),
    });
    query.on('fields', (next: mysql.FieldPacket[] | undefined) => {
      fields = next;
      if (next) sets.push(collect.set(next.map((f) => f.name)));
    });
    query.on('result', (row: unknown) => {
      if (Array.isArray(row)) collect.add(sets.at(-1)!, (row as (Buffer | null)[]).map(decode));
      // L'accusé de fin d'une procédure suit ses résultats : on ne l'affiche que seul.
      else if (!sets.length) sets.push({ columns: [], rows: [], truncated: false, affected: (row as mysql.ResultSetHeader).affectedRows });
    });
    query.on('error', reject);
    query.on('end', () => resolve(sets));
  });
}

/** MySQL et MariaDB. */
export function mysqlAdapter(config: ConnectionConfig): Adapter {
  const describe = describer(config.engine);
  const timeout = queryTimeout(config);

  const connect = async (database?: string) => {
    const conn = await mysql.createConnection({
      database: database || undefined,
      host: config.host,
      port: config.port ?? 3306,
      user: config.username,
      password: config.password,
      ssl: config.tls ? { rejectUnauthorized: config.tlsVerify } : undefined,
      connectTimeout: TIMEOUT_MS,
    });
    conn.on('error', () => {});
    return conn;
  };

  async function session<T>(_database: string, write: boolean, fn: (exec: Exec) => Promise<T>, raw = false): Promise<T> {
    const conn = await connect();
    try {
      // En mode non strict, le serveur tronquerait silencieusement une valeur invalide.
      if (write) await conn.query("set session sql_mode = concat(@@sql_mode, ',STRICT_ALL_TABLES')");
      return await fn(async (sql, params = []) => {
        const [result] = await conn.query({
          sql,
          values: params,
          timeout,
          // Les colonnes de la grille sont aliasées _oN ; le catalogue garde les types natifs.
          ...(raw ? { typeCast: (field: mysql.TypeCastField, next: () => unknown) => (field.name.startsWith('_o') ? field.buffer() : next()) } : {}),
        });
        return Array.isArray(result)
          ? { rows: result as Record<string, unknown>[], affected: 0 }
          : { rows: [], affected: result.affectedRows };
      });
    } finally {
      await conn.end().catch(() => conn.destroy());
    }
  }

  function run<T>(fn: (q: <R>(sql: string, params?: Param[]) => Promise<R[]>) => Promise<T>) {
    return session('', false, (exec) => fn(async <R>(sql: string, params: Param[] = []) => (await exec(sql, params)).rows as R[]));
  }

  const rawSession = <T>(database: string, write: boolean, fn: (exec: Exec) => Promise<T>) => session(database, write, fn, true);
  const sql = { dialect, describe, session: rawSession, transaction: inTransaction(rawSession) };

  const admin = sqlAdmin({
    engine: config.engine === 'mariadb' ? 'mariadb' : 'mysql',
    query: <R>(_database: string, text: string, params: Param[] = []) =>
      run(async (q) => q<R>(text, params)),
    // MySQL valide chaque instruction DDL : pas de transaction possible.
    // La base courante est nécessaire : la définition d'une vue nomme ses tables sans la préciser.
    async run(database, statements) {
      const conn = await connect(database);
      try {
        for (const statement of statements) await conn.query({ sql: statement, timeout });
      } finally {
        await conn.end().catch(() => conn.destroy());
      }
    },
  });

  return {
    ...sqlData(sql),
    ...sqlBuilder(sql),
    planAdmin: admin,
    importRows: sqlImport(sql),

    listUsers: () =>
      run(async (q) =>
        (await q<{ u: string; h: string }>(
          "select user as u, host as h from mysql.user where user not like 'mysql.%' and user <> '' order by 1, 2",
        )).map((r) => ({ username: String(r.u), host: String(r.h), details: '' })),
      ),

    async runQuery(database, text, { maxRows, signal }) {
      const conn = await connect(database);
      try {
        const cancel = async () => {
          const other = await connect();
          await other.query(`kill query ${Number(conn.threadId)}`).finally(() => other.end());
        };
        // Le délai du pilote ne s'applique pas aux requêtes en flux : on tue la requête nous-mêmes.
        const deadline = AbortSignal.timeout(timeout);
        const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
        return await cancellable(stop, cancel, () => execute(conn, text, maxRows)).catch((err) => {
          if (deadline.aborted) throw new Error(`Query timeout (${timeout / 1000} s)`);
          throw err;
        });
      } finally {
        await conn.end().catch(() => conn.destroy());
      }
    },

    listColumns: (database) =>
      run(async (q) =>
        toTables(
          await q(
            `select table_name as t, column_name as c, data_type as y from information_schema.columns
              where table_schema = ? order by 1, ordinal_position limit 20000`,
            [database],
          ),
        ),
      ),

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

    describe: (ref) => session(ref.database, false, (exec) => describe(exec, ref)),
  };
}
