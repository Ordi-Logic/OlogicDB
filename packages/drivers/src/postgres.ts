import pg from 'pg';
import type { ColumnInfo, IndexInfo, KeyInfo, ObjectDescription } from '@ologicdb/shared';
import { sqlData, type Dialect, type Exec, type Param } from './sql';
import { NotFoundError, TIMEOUT_MS, type Adapter, type ConnectionConfig, type ObjectRef } from './types';

const quote = (id: string) => `"${id.replaceAll('"', '""')}"`;

const dialect: Dialect = {
  quote,
  param: (n) => `$${n}`,
  table: ({ schema = 'public', name }) => `${quote(schema)}.${quote(name)}`,
  like: (column, param) => `${column}::text ilike ${param} escape '\\'`,
  likeSpecials: /[\\%_]/g,
  // Lecture en texte pour ne rien perdre (numériques, dates, tableaux…).
  select: (c) => (c.type === 'bytea' ? quote(c.name) : `${quote(c.name)}::text`),
  decode: (v, c) => {
    if (c.type === 'smallint' || c.type === 'integer') return Number(v);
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

export function postgres(config: ConnectionConfig): Adapter {
  async function session<T>(database: string, _write: boolean, fn: (exec: Exec) => Promise<T>): Promise<T> {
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

  return {
    ...sqlData({ dialect, session, describe: describeWith }),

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
