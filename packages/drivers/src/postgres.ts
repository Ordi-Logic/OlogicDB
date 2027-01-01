import pg from 'pg';
import type { ColumnInfo, IndexInfo, KeyInfo, ObjectDescription } from '@ologicdb/shared';
import { sqlBuilder } from './builder';
import { cancellable, collector, numberOrNull, sessionId, toTables } from './run';
import { sqlAdmin } from './adminSql';
import { bucket } from './group';
import { explainable, postgresPlan } from './plan';
import { drainServer, reuse } from './pool';
import { postgresBackup } from './sqlBackup';
import { readSchema, type CatalogObject } from './schema';
import { inTransaction, sqlData, sqlImport, type Dialect, type Exec, type Param } from './sql';
import { BATCH, NotFoundError, TABLE_COUNT_MAX, TIMEOUT_MS, type Adapter, type ConnectionConfig, type ObjectRef, type RawSet, type RawValue } from './types';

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

/** Colonnes, index et clés de plusieurs tables, en trois requêtes. */
async function catalog(exec: Exec, oids: number[]): Promise<(oid: number, schema: string) => ObjectDescription> {
  const q = async <R>(sql: string, params: Param[] = []) => (await exec(sql, params)).rows as R[];
  // Un seul paramètre, quel que soit le nombre de tables.
  const list = `{${oids.join(',')}}`;
  const found = await q<ColumnInfo & { table: number; identity: boolean }>(
    `select a.attrelid as "table", a.attidentity <> '' as identity, a.attname as name, format_type(a.atttypid, a.atttypmod) as type, not a.attnotnull as nullable,
            pg_get_expr(d.adbin, d.adrelid) as "default",
            exists(select 1 from pg_index i where i.indrelid = a.attrelid and i.indisprimary and a.attnum = any(i.indkey)) as "primaryKey"
       from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
      where a.attrelid = any($1::oid[]) and a.attnum > 0 and not a.attisdropped order by a.attrelid, a.attnum`,
    [list],
  );
  const indexRows = await q<IndexInfo & { table: number }>(
    `select i.indrelid as "table", c.relname as name, i.indisunique as "unique", i.indisprimary as "primary",
            array(select pg_get_indexdef(i.indexrelid, k, true) from generate_series(1, i.indnkeyatts) k) as columns
       from pg_index i join pg_class c on c.oid = i.indexrelid where i.indrelid = any($1::oid[]) order by 2`,
    [list],
  );
  const keyRows = await q<KeyInfo & { table: number; refSchema: string | null; refTable: string | null; refColumns: string[] }>(
    `select con.conrelid as "table", con.conname as name,
            case con.contype when 'p' then 'primary' when 'f' then 'foreign' when 'u' then 'unique' else 'check' end as kind,
            array(select a.attname::text from unnest(con.conkey) with ordinality k(n, o)
                    join pg_attribute a on a.attrelid = con.conrelid and a.attnum = k.n order by k.o) as columns,
            (select n.nspname from pg_class r join pg_namespace n on n.oid = r.relnamespace where r.oid = con.confrelid) as "refSchema",
            (select r.relname from pg_class r where r.oid = con.confrelid) as "refTable",
            array(select a.attname::text from unnest(con.confkey) with ordinality k(n, o)
                    join pg_attribute a on a.attrelid = con.confrelid and a.attnum = k.n order by k.o) as "refColumns"
       from pg_constraint con where con.conrelid = any($1::oid[]) and con.contype in ('p','f','u','c') order by 2`,
    [list],
  );
  const byTable = <T extends { table: number }>(rows: T[]) => bucket(rows, (r) => Number(r.table));
  const columns = byTable(found);
  const indexes = byTable(indexRows);
  const keys = byTable(keyRows);

  return (oid, schema) => ({
    columns: (columns.get(oid) ?? []).map(({ table, identity, ...c }): ColumnInfo =>
      identity || c.default?.startsWith('nextval(') ? { ...c, autoIncrement: true } : c,
    ),
    indexes: (indexes.get(oid) ?? []).map(({ table, ...index }) => index),
    keys: (keys.get(oid) ?? []).map(({ table, refSchema, refTable, refColumns, ...k }) =>
      refTable ? { ...k, ...(refSchema && refSchema !== schema ? { refSchema } : {}), refTable, refColumns } : k,
    ),
  });
}

async function describeWith(exec: Exec, { schema = 'public', name }: ObjectRef): Promise<ObjectDescription> {
  const { rows } = await exec(
    'select c.oid from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = $1 and c.relname = $2',
    [schema, name],
  );
  if (!rows[0]) throw new NotFoundError(name);
  const oid = Number(rows[0].oid);
  return (await catalog(exec, [oid]))(oid, schema);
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

/** Connexions ouvertes de front : assez pour ne pas attendre, loin de `max_connections`. */
const PARALLEL = 5;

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

  async function withClient<T>(database: string, fn: (client: pg.Client) => Promise<T>): Promise<T> {
    const client = await connect(database);
    try {
      return await fn(client);
    } finally {
      await client.end().catch(() => {});
    }
  }

  /** La requête en cours est interrompue par une seconde connexion quand `signal` s'interrompt. */
  function interruptibleClient<T>(database: string, signal: AbortSignal | undefined, fn: (client: pg.Client) => Promise<T>): Promise<T> {
    return withClient(database, async (client) => {
      const [backend] = (await client.query<{ pid: number }>('select pg_backend_pid() as pid')).rows;
      const cancel = async () => {
        const other = await connect(database);
        await other.query('select pg_cancel_backend($1)', [backend!.pid]).finally(() => other.end());
      };
      return cancellable(signal, cancel, () => fn(client));
    });
  }

  const executor = (client: pg.Client): Exec => async (sql, params = []) => {
    const result = await client.query(sql, params);
    return { rows: result.rows, affected: result.rowCount ?? 0 };
  };

  const pooled = {
    alive: (client: pg.Client) => client.query('select 1'),
    close: (client: pg.Client) => client.end(),
  };
  const session = <T>(database: string, write: boolean, fn: (exec: Exec) => Promise<T>) => {
    const use = (client: pg.Client) => fn(executor(client));
    return write ? withClient(database, use) : reuse(config, database, { ...pooled, open: () => connect(database) }, use);
  };

  function run<T>(database: string, fn: (q: <R>(sql: string, params?: Param[]) => Promise<R[]>) => Promise<T>) {
    return session(database, false, (exec) => fn(async <R>(sql: string, params: Param[] = []) => (await exec(sql, params)).rows as R[]));
  }

  /** Curseur du serveur : les lignes ne partent qu'à la demande. */
  async function* cursor(database: string, statement: string, params: Param[]) {
    const client = await connect(database);
    try {
      await client.query('begin read only');
      await client.query(`declare ologicdb_export no scroll cursor for ${statement}`, params);
      for (;;) {
        const { rows } = await client.query<Record<string, unknown>>(`fetch forward ${BATCH} from ologicdb_export`);
        if (!rows.length) return;
        yield rows;
      }
    } finally {
      await client.end().catch(() => {});
    }
  }

  const sql = {
    cursor, dialect, session, transaction: inTransaction(session), describe: describeWith,
    interruptible: <T>(database: string, signal: AbortSignal, fn: (exec: Exec) => Promise<T>) =>
      interruptibleClient(database, signal, (client) => fn(executor(client))),
  };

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

    runQuery: (database, text, { maxRows, signal }) => interruptibleClient(database, signal, (client) => execute(client, text, maxRows)),

    backup: postgresBackup(config, () =>
      run('', async (q) => Math.floor(Number((await q<{ v: string }>("select current_setting('server_version_num') v"))[0]!.v) / 10_000)),
    ),

    async explain(database, text, signal) {
      const statement = explainable(text);
      return interruptibleClient(database, signal, async (client) => {
        // Protocole étendu : le serveur refuse alors plusieurs instructions.
        const query = { text: `explain (format json) ${statement}`, queryMode: 'extended' } as pg.QueryConfig;
        const { rows } = await client.query<{ 'QUERY PLAN': { Plan: Record<string, unknown> }[] }>(query);
        const plans = rows[0]!['QUERY PLAN'];
        return { nodes: plans.map((p) => postgresPlan(p.Plan)), raw: JSON.stringify(plans, null, 2) };
      });
    },

    server: {
      async databases() {
        const found = await run('', (q) =>
          q<{ n: string; size: string | null }>(
            `select datname as n, case when has_database_privilege(datname, 'CONNECT') then pg_database_size(datname) end as size
               from pg_database where not datistemplate and datallowconn order by 1`,
          ),
        );
        // Le catalogue des tables est propre à chaque base : une connexion par base, quelques-unes à la fois.
        const describe = async (d: (typeof found)[number], i: number) => {
          const tables = i < TABLE_COUNT_MAX
            ? await run(d.n, (q) =>
                q<{ n: string }>(
                  `select count(*) as n from pg_class c join pg_namespace s on s.oid = c.relnamespace
                    where c.relkind in ('r','p') and s.nspname !~ '^pg_' and s.nspname <> 'information_schema'`,
                ),
              ).then((r) => Number(r[0]!.n), () => null)
            : null;
          return { name: d.n, size: numberOrNull(d.size), tables, system: d.n === 'postgres' };
        };
        const result = [];
        for (let i = 0; i < found.length; i += PARALLEL) {
          result.push(...(await Promise.all(found.slice(i, i + PARALLEL).map((d, n) => describe(d, i + n)))));
        }
        return result;
      },

      info: () =>
        run('', async (q) => {
          const [r] = await q<{ version: string; host: string | null; uptime: string; connections: string; max: string }>(
            `select current_setting('server_version') as version, host(inet_server_addr()) as host,
                    floor(extract(epoch from now() - pg_postmaster_start_time())) as uptime,
                    (select count(*) from pg_stat_activity where backend_type = 'client backend') as connections,
                    current_setting('max_connections') as max`,
          );
          return {
            version: r!.version, edition: null, host: r!.host,
            uptime: Number(r!.uptime), connections: Number(r!.connections), maxConnections: Number(r!.max),
          };
        }),

      sessions: () =>
        run('', async (q) =>
          (await q<{ id: number; u: string | null; d: string | null; client: string | null; status: string; seconds: string | null; query: string | null }>(
            `select pid as id, usename as u, datname as d, host(client_addr) as client, state as status,
                    floor(extract(epoch from now() - query_start)) as seconds, query
               from pg_stat_activity
              where backend_type = 'client backend' and state <> 'idle' and pid <> pg_backend_pid()
              order by query_start`,
          )).map((r) => ({
            id: String(r.id), user: r.u ?? '', database: r.d ?? '', client: r.client ?? '',
            status: r.status, seconds: Number(r.seconds ?? 0), query: r.query ?? '',
          })),
        ),

      async kill(id) {
        const pid = sessionId(id);
        await run('', (q) => q('select pg_cancel_backend($1)', [pid]));
      },
    },

    schema: (database) =>
      session(database, false, async (exec) => {
        const { rows } = await exec(
          `select s.nspname as s, c.relname as n, (c.relkind in ('v','m'))::int as view, c.oid
             from pg_class c join pg_namespace s on s.oid = c.relnamespace
            where c.relkind in ('r','p','v','m','f') and not c.relispartition
              and s.nspname !~ '^pg_' and s.nspname <> 'information_schema' order by 1, 2`,
        );
        const oids = new Map(rows.map((r) => [JSON.stringify([r.s, r.n]), Number(r.oid)]));
        const oid = (ref: { schema?: string; name: string }) => oids.get(JSON.stringify([ref.schema, ref.name]))!;
        return readSchema(rows as unknown as CatalogObject[], async (refs) => {
          const describe = await catalog(exec, refs.map(oid));
          return (ref) => describe(oid(ref), ref.schema!);
        });
      }),

    tableStats: (database) =>
      run(database, async (q) =>
        (await q<{ s: string; n: string; view: boolean; r: string | null; size: string | null; ix: string | null }>(
          `select s.nspname as s, c.relname as n, c.relkind in ('v','m') as view,
                  case when c.relkind <> 'v' and c.reltuples >= 0 then c.reltuples::bigint end as r,
                  case when c.relkind <> 'v' then pg_table_size(c.oid) end as size,
                  case when c.relkind <> 'v' then pg_indexes_size(c.oid) end as ix
             from pg_class c join pg_namespace s on s.oid = c.relnamespace
            where c.relkind in ('r','p','v','m','f') and s.nspname !~ '^pg_' and s.nspname <> 'information_schema'
            order by 1, 2`,
        )).map((o) => ({
          schema: o.s,
          name: o.n,
          kind: o.view ? 'view' as const : 'table' as const,
          rows: numberOrNull(o.r),
          size: numberOrNull(o.size),
          indexSize: numberOrNull(o.ix),
        })),
      ),

    listColumns: (database) =>
      run(database, async (q) =>
        toTables(
          await q(
            `select table_schema as s, table_name as t, column_name as c, data_type as y from information_schema.columns
              where table_schema not in ('pg_catalog','information_schema') order by 1, 2, ordinal_position limit 20000`,
          ),
        ),
      ),

    // Une connexion gardée ne dirait rien d'un mot de passe changé depuis.
    test: async () => {
      await drainServer(config);
      return run('', async (q) => (await q<{ v: string }>("select current_setting('server_version') v"))[0]!.v);
    },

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
