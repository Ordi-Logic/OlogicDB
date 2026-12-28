import pg from 'pg';
import type { ColumnInfo, IndexInfo, KeyInfo, ObjectDescription } from '@ologicdb/shared';
import { sqlBuilder } from './builder';
import { cancellable, collector, toTables } from './run';
import { sqlAdmin } from './adminSql';
import { inTransaction, sqlData, sqlImport, type Dialect, type Exec, type Param } from './sql';
import { NotFoundError, TIMEOUT_MS, type Adapter, type ConnectionConfig, type ObjectRef, type RawSet, type RawValue } from './types';

const quote = (id: string) => `"${id.replaceAll('"', '""')}"`;

const dialect: Dialect = {
  quote,
  param: (n) => `$${n}`,
  table: ({ schema = 'public', name }) => `${quote(schema)}.${quote(name)}`,
  like: (column, param) => `${column}::text ilike ${param} escape '\\'`,
  likeSpecials: /[\\%_]/g,
  // Lecture en texte pour ne rien perdre (numériques, dates, tableaux…).
  select: (expression, type) => (type === 'bytea' ? expression : `${expression}::text`),
  decode: (v, c) => {
    if (c.type === 'smallint' || c.type === 'integer') return Number(v);
    if (Buffer.isBuffer(v)) return v;
    if (c.type === 'boolean') return v === 'true';
    return v as string;
  },
  readOnly: (c) => c.type === 'bytea',
  paginate: (order, limit, offset) => `${order && ` order by ${order}`} limit ${limit} offset ${offset}`,
  insertDefaults: (table) => `insert into ${table} default values`,
};

async function describeWith(exec: Exec, { schema = 'public', name }: ObjectRef): Promise<ObjectDescription> {
  const q = async <R>(sql: string, params: Param[] = []) => (await exec(sql, params)).rows as R[];
  const [table] = await q<{ oid: number }>(
    'select c.oid from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = $1 and c.relname = $2',
    [schema, name],
  );
  if (!table) throw new NotFoundError(name);
  const columns = await q<ColumnInfo>(
    `select a.attname as name, format_type(a.atttypid, a.atttypmod) as type, not a.attnotnull as nullable,
            pg_get_expr(d.adbin, d.adrelid) as "default",
            exists(select 1 from pg_index i where i.indrelid = a.attrelid and i.indisprimary and a.attnum = any(i.indkey)) as "primaryKey"
       from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
      where a.attrelid = $1 and a.attnum > 0 and not a.attisdropped order by a.attnum`,
    [table.oid],
  );
  const indexes = await q<IndexInfo>(
    `select c.relname as name, i.indisunique as "unique", i.indisprimary as "primary",
            array(select pg_get_indexdef(i.indexrelid, k, true) from generate_series(1, i.indnkeyatts) k) as columns
       from pg_index i join pg_class c on c.oid = i.indexrelid where i.indrelid = $1 order by 1`,
    [table.oid],
  );
  const keys = await q<KeyInfo & { refTable: string | null; refColumns: string[] }>(
    `select con.conname as name,
            case con.contype when 'p' then 'primary' when 'f' then 'foreign' when 'u' then 'unique' else 'check' end as kind,
            array(select a.attname::text from unnest(con.conkey) with ordinality k(n, o)
                    join pg_attribute a on a.attrelid = con.conrelid and a.attnum = k.n order by k.o) as columns,
            case when con.contype = 'f' then con.confrelid::regclass::text end as "refTable",
            array(select a.attname::text from unnest(con.confkey) with ordinality k(n, o)
                    join pg_attribute a on a.attrelid = con.confrelid and a.attnum = k.n order by k.o) as "refColumns"
       from pg_constraint con where con.conrelid = $1 and con.contype in ('p','f','u','c') order by 1`,
    [table.oid],
  );
  return {
    columns,
    indexes,
    keys: keys.map(({ refTable, refColumns, ...k }) => (refTable ? { ...k, refTable, refColumns } : k)),
  };
}

/** Plusieurs instructions sont admises ; chacune produit un résultat. */
function execute(client: pg.Client, text: string, maxRows: number): Promise<RawSet[]> {
  const collect = collector(maxRows);
  const sets = new Map<pg.ResultBuilder, RawSet>();
  return new Promise((resolve, reject) => {
    const query = new pg.Query({ text, rowMode: 'array', types: rawTypes } as pg.QueryConfig);
    query.on('row', (row: unknown, result?: pg.ResultBuilder) => {
      let set = sets.get(result!);
      if (!set) sets.set(result!, (set = collect.set(result!.fields.map((f) => f.name))));
      collect.add(set, row as RawValue[]);
    });
    query.on('error', reject);
    query.on('end', (result) => {
      const results = ([] as pg.ResultBuilder[]).concat(result);
      resolve(
        results.map((r) => {
          const set = sets.get(r);
          if (set) return set;
          // Sans ligne : soit une lecture vide (colonnes connues), soit une écriture.
          const empty = collect.set((r.fields ?? []).map((f) => f.name));
          return r.fields?.length ? empty : { ...empty, affected: r.rowCount ?? 0 };
        }),
      );
    });
    client.query(query);
  });
}

/** Lecture des requêtes libres : texte, sauf petits entiers, booléens et binaires. */
const rawTypes = {
  getTypeParser: (oid: number) => {
    if (oid === 21 || oid === 23) return Number;
    if (oid === 16) return (v: string) => v === 't';
    if (oid === 17) return pg.types.getTypeParser(17);
    return (v: string) => v;
  },
} as pg.CustomTypesConfig;

export function postgres(config: ConnectionConfig): Adapter {
  const connect = async (database: string) => {
    const client = new pg.Client({
      host: config.host,
      port: config.port ?? 5432,
      user: config.username,
      password: config.password,
      database: database || config.database || 'postgres',
      ssl: config.tls ? { rejectUnauthorized: config.tlsVerify } : false,
      connectionTimeoutMillis: TIMEOUT_MS,
      statement_timeout: config.timeoutMs ?? TIMEOUT_MS,
    });
    client.on('error', () => {}); // l'erreur remonte par la requête en cours
    await client.connect();
    return client;
  };

  async function session<T>(database: string, _write: boolean, fn: (exec: Exec) => Promise<T>): Promise<T> {
    const client = await connect(database);
    try {
      return await fn(async (sql, params = []) => {
        const result = await client.query(sql, params);
        return { rows: result.rows, affected: result.rowCount ?? 0 };
      });
    } finally {
      await client.end().catch(() => {});
    }
  }

  function run<T>(database: string, fn: (q: <R>(sql: string, params?: Param[]) => Promise<R[]>) => Promise<T>) {
    return session(database, false, (exec) => fn(async <R>(sql: string, params: Param[] = []) => (await exec(sql, params)).rows as R[]));
  }

  const sql = { dialect, session, transaction: inTransaction(session), describe: describeWith };

  const admin = sqlAdmin({
    engine: 'postgres',
    // La base de maintenance, jamais celle qu'on voudrait supprimer.
    query: <R>(database: string, text: string, params: Param[] = []) =>
      session(database || 'postgres', false, async (exec) => (await exec(text, params)).rows as R[]),
    run: (database, statements, atomic) =>
      (atomic ? inTransaction(session) : <T>(d: string, fn: (exec: Exec) => Promise<T>) => session(d, true, fn))(database || 'postgres', async (exec) => {
        for (const statement of statements) await exec(statement);
      }),
  });

  return {
    ...sqlData(sql),
    ...sqlBuilder(sql),
    planAdmin: admin,
    importRows: sqlImport(sql),

    listUsers: () =>
      run('', async (q) =>
        (await q<{ n: string; s: boolean; c: boolean; l: boolean }>(
          "select rolname as n, rolsuper as s, rolcreatedb as c, rolcanlogin as l from pg_roles where rolname !~ '^pg_' and rolcanlogin order by 1",
        )).map((r) => ({ username: r.n, details: [r.s && 'superuser', r.c && 'createdb'].filter(Boolean).join(', ') })),
      ),

    async runQuery(database, text, { maxRows, signal }) {
      const client = await connect(database);
      try {
        const [backend] = (await client.query<{ pid: number }>('select pg_backend_pid() as pid')).rows;
        const cancel = async () => {
          const other = await connect(database);
          await other.query('select pg_cancel_backend($1)', [backend!.pid]).finally(() => other.end());
        };
        return await cancellable(signal, cancel, () => execute(client, text, maxRows));
      } finally {
        await client.end().catch(() => {});
      }
    },

    listColumns: (database) =>
      run(database, async (q) =>
        toTables(
          await q(
            `select table_schema as s, table_name as t, column_name as c, data_type as y from information_schema.columns
              where table_schema not in ('pg_catalog','information_schema') order by 1, 2, ordinal_position limit 20000`,
          ),
        ),
      ),

    test: () => run('', async (q) => (await q<{ v: string }>("select current_setting('server_version') v"))[0]!.v),

    listDatabases: () =>
      run('', async (q) =>
        (await q<{ n: string }>('select datname n from pg_database where not datistemplate and datallowconn order by 1')).map((r) => r.n),
      ),

    listSchemas: (database) =>
      run(database, async (q) =>
        (await q<{ n: string }>(
          "select nspname n from pg_namespace where nspname !~ '^pg_' and nspname <> 'information_schema' order by 1",
        )).map((r) => r.n),
      ),

    listObjects: (database, schema = 'public') =>
      run(database, (q) =>
        q(
          `select c.relname as name, case when c.relkind in ('v','m') then 'view' else 'table' end as kind
             from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = $1 and c.relkind in ('r','p','v','m','f') order by 1`,
          [schema],
        ),
      ),

    describe: (ref) => session(ref.database, false, (exec) => describeWith(exec, ref)),
  };
}
