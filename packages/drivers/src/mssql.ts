import sql from 'mssql';
import { sqlBuilder } from './builder';
import { cancellable, collector, numberOrNull, sessionId, toTables } from './run';
import type { ColumnInfo, KeyInfo, ObjectDescription } from '@ologicdb/shared';
import { bucket, groupBy } from './group';
import { sqlAdmin } from './adminSql';
import { explainable, mssqlPlan } from './plan';
import { drainServer, reuse } from './pool';
import { mssqlBackup } from './mssqlBackup';
import { readSchema, type CatalogObject } from './schema';
import { sqlData, sqlImport, type Dialect, type Exec, type Param, type Sql } from './sql';
import { BATCH, NotFoundError, TABLE_COUNT_MAX, TIMEOUT_MS, type Adapter, type ConnectionConfig, type ObjectRef, type RawSet, type RawValue } from './types';

const quote = (id: string) => `[${id.replaceAll(']', ']]')}]`;
const base = (type: string) => type.split('(')[0]!;
const READ_ONLY = ['binary', 'varbinary', 'image', 'timestamp', 'rowversion', 'geography', 'geometry', 'hierarchyid', 'sql_variant'];

/** Conversion en texte côté serveur : le pilote perdrait la précision des décimaux et des dates. */
function selectAs(id: string, type: string): string {
  const t = base(type);
  if (['binary', 'varbinary', 'image', 'timestamp', 'rowversion'].includes(t)) return id;
  if (['geography', 'geometry', 'hierarchyid'].includes(t)) return `${id}.ToString()`;
  const style = { float: 3, real: 3, money: 2, smallmoney: 2, date: 23, time: 121, datetime: 121, datetime2: 121, smalldatetime: 121, datetimeoffset: 121 }[t];
  return `convert(nvarchar(max), ${id}${style === undefined ? '' : `, ${style}`})`;
}

const dialect: Dialect = {
  quote,
  param: (n) => `@p${n}`,
  table: ({ schema = 'dbo', name }) => `${quote(schema)}.${quote(name)}`,
  like: (column, param) => `convert(nvarchar(max), ${column}) like ${param} escape '\\'`,
  likeSpecials: /[\\%_[]/g,
  select: selectAs,
  decode: (value, c) => {
    if (Buffer.isBuffer(value)) return value;
    if (['tinyint', 'smallint', 'int'].includes(c.type)) return Number(value);
    if (c.type === 'bit') return value === '1';
    return value as string;
  },
  readOnly: (c) => READ_ONLY.includes(base(c.type)),
  paginate: (order, limit, offset) => ` order by ${order || '(select null)'} offset ${offset} rows fetch next ${limit} rows only`,
  insertDefaults: (table) => `insert into ${table} default values`,
};

/** Le pilote convertit les valeurs : les dates sont remises sous forme de texte, à la milliseconde. */
function raw(value: unknown): RawValue {
  if (value instanceof Date) return value.toISOString().replace('T', ' ').replace('Z', '');
  if (value === null || value === undefined) return null;
  if (Buffer.isBuffer(value) || ['string', 'number', 'boolean'].includes(typeof value)) return value as RawValue;
  return JSON.stringify(value);
}

function execute(request: sql.Request, text: string, maxRows: number): Promise<RawSet[]> {
  const collect = collector(maxRows);
  const sets: RawSet[] = [];
  let affected = 0;
  let failure: Error | undefined;
  return new Promise((resolve, reject) => {
    request.stream = true;
    request.arrayRowMode = true;
    request.on('recordset', (columns: unknown) => sets.push(collect.set((columns as { name: string }[]).map((c) => c.name))));
    request.on('row', (row: unknown[]) => collect.add(sets.at(-1)!, row.map(raw)));
    request.on('rowsaffected', (n: number) => (affected += n));
    request.on('error', (err) => (failure ??= err));
    request.on('done', () => {
      if (failure) reject(failure);
      else resolve(sets.length ? sets : [{ columns: [], rows: [], truncated: false, affected }]);
    });
    void request.batch(text);
  });
}

/** Colonnes, index et clés d'un objet, ou de toutes les tables de la base, en trois requêtes. */
async function catalog(exec: Exec, object?: number): Promise<(id: number, schema: string) => ObjectDescription> {
  const q = async <R>(sql: string) => (await exec(sql, object === undefined ? [] : [object])).rows as R[];
  // Un texte qui ne change pas d'un appel à l'autre : SQL Server garde son plan.
  const wanted = object === undefined ? 'in (select object_id from sys.tables where is_ms_shipped = 0)' : '= @p1';

  const raw = await q<{ table: number; name: string; type: string; len: number; prec: number; scale: number; nullable: boolean; def: string | null; pk: number; auto: boolean }>(
    `select c.object_id as [table], c.name, t.name as type, c.max_length as len, c.precision as prec, c.scale, c.is_nullable as nullable,
            d.definition as def, c.is_identity as auto,
            case when exists(select 1 from sys.indexes i join sys.index_columns ic
                    on ic.object_id = i.object_id and ic.index_id = i.index_id
                  where i.object_id = c.object_id and i.is_primary_key = 1 and ic.column_id = c.column_id) then 1 else 0 end as pk
       from sys.columns c join sys.types t on t.user_type_id = c.user_type_id
       left join sys.default_constraints d on d.object_id = c.default_object_id
      where c.object_id ${wanted} order by c.object_id, c.column_id`,
  );
  const indexRows = await q<{ table: number; name: string; col: string; unique: boolean; primary: boolean }>(
    `select i.object_id as [table], i.name, c.name as col, i.is_unique as [unique], i.is_primary_key as [primary]
       from sys.indexes i
       join sys.index_columns ic on ic.object_id = i.object_id and ic.index_id = i.index_id and ic.is_included_column = 0
       join sys.columns c on c.object_id = ic.object_id and c.column_id = ic.column_id
      where i.object_id ${wanted} and i.name is not null order by i.name, ic.key_ordinal`,
  );
  const keyRows = await q<{ table: number; name: string; kind: KeyInfo['kind']; col: string | null; refSchema: string | null; refTable: string | null; refColumn: string | null }>(
    `select k.parent_object_id as [table], k.name, case k.type when 'PK' then 'primary' else 'unique' end as kind, c.name as col,
            cast(null as sysname) as refSchema, cast(null as sysname) as refTable, cast(null as sysname) as refColumn, ic.key_ordinal as o
       from sys.key_constraints k
       join sys.index_columns ic on ic.object_id = k.parent_object_id and ic.index_id = k.unique_index_id
       join sys.columns c on c.object_id = ic.object_id and c.column_id = ic.column_id
      where k.parent_object_id ${wanted}
     union all
     select f.parent_object_id, f.name, 'foreign', c.name, object_schema_name(f.referenced_object_id), object_name(f.referenced_object_id),
            rc.name, fc.constraint_column_id
       from sys.foreign_keys f
       join sys.foreign_key_columns fc on fc.constraint_object_id = f.object_id
       join sys.columns c on c.object_id = fc.parent_object_id and c.column_id = fc.parent_column_id
       join sys.columns rc on rc.object_id = fc.referenced_object_id and rc.column_id = fc.referenced_column_id
      where f.parent_object_id ${wanted}
     union all
     select ck.parent_object_id, ck.name, 'check', c.name, null, null, null, 1
       from sys.check_constraints ck
       left join sys.columns c on c.object_id = ck.parent_object_id and c.column_id = ck.parent_column_id
      where ck.parent_object_id ${wanted}
     order by name, o`,
  );
  const byTable = <T extends { table: number }>(rows: T[]) => bucket(rows, (r) => Number(r.table));
  const columns = byTable(raw);
  const indexes = byTable(indexRows);
  const keys = byTable(keyRows);

  return (id, schema) => ({
    columns: (columns.get(id) ?? []).map((c): ColumnInfo => ({
      name: c.name,
      type: formatType(c.type, c.len, c.prec, c.scale),
      nullable: c.nullable,
      default: c.def,
      primaryKey: c.pk === 1,
      ...(c.auto ? { autoIncrement: true } : {}),
    })),
    indexes: groupBy(
      indexes.get(id) ?? [],
      (r) => r.name,
      (r) => ({ name: r.name, columns: [] as string[], unique: r.unique, primary: r.primary }),
      (acc, r) => acc.columns.push(r.col),
    ),
    keys: groupBy<(typeof keyRows)[number], KeyInfo>(
      keys.get(id) ?? [],
      (r) => r.name,
      (r) => ({
        name: r.name,
        kind: r.kind,
        columns: [],
        ...(r.refTable ? { ...(r.refSchema && r.refSchema !== schema ? { refSchema: r.refSchema } : {}), refTable: r.refTable, refColumns: [] } : {}),
      }),
      (acc, r) => {
        if (r.col) acc.columns.push(r.col);
        if (r.refColumn) acc.refColumns?.push(r.refColumn);
      },
    ),
  });
}

async function describeWith(exec: Exec, { schema = 'dbo', name }: ObjectRef): Promise<ObjectDescription> {
  const { rows } = await exec(
    "select object_id as id from sys.objects where schema_id = schema_id(@p1) and name = @p2 and type in ('U','V')",
    [schema, name],
  );
  if (!rows[0]) throw new NotFoundError(name);
  const id = Number(rows[0].id);
  return (await catalog(exec, id))(id, schema);
}

export function mssql(config: ConnectionConfig): Adapter {
  const connect = async (database: string) => {
    const pool = new sql.ConnectionPool({
      server: config.host,
      port: config.port ?? 1433,
      user: config.username,
      password: config.password,
      database: database || config.database || 'master',
      connectionTimeout: TIMEOUT_MS,
      requestTimeout: config.timeoutMs ?? TIMEOUT_MS,
      options: { encrypt: config.tls, trustServerCertificate: !config.tlsVerify },
      pool: { max: 1 },
    });
    pool.on('error', () => {});
    await pool.connect();
    return pool;
  };

  async function withPool<T>(database: string, fn: (pool: sql.ConnectionPool) => Promise<T>): Promise<T> {
    const pool = await connect(database);
    try {
      return await fn(pool);
    } finally {
      await pool.close().catch(() => {});
    }
  }

  const pooled = {
    alive: (pool: sql.ConnectionPool) => pool.request().query('select 1'),
    close: (pool: sql.ConnectionPool) => pool.close(),
  };

  const session = <T>(database: string, write: boolean, fn: (exec: Exec) => Promise<T>) => {
    const use = (pool: sql.ConnectionPool) => fn(executor(() => pool.request()));
    return write ? withPool(database, use) : reuse(config, database, { ...pooled, open: () => connect(database) }, use);
  };

  function executor(request: () => sql.Request): Exec {
    return async (text, params = []) => {
      const next = request();
      params.forEach((value, i) => next.input(`p${i + 1}`, value));
      // rowsAffected inclurait les lignes touchées par d'éventuels déclencheurs.
      const write = /^(update|delete) /.test(text);
      const result = await next.query(write ? `${text}; select @@rowcount as n` : text);
      const rows = (result.recordset ?? []) as unknown as Record<string, unknown>[];
      return write ? { rows: [], affected: Number(rows[0]?.n) } : { rows, affected: 0 };
    };
  }

  /** Le pool recycle sa connexion entre les requêtes : seul l'objet Transaction la retient. */
  async function transaction<T>(database: string, fn: (exec: Exec, request: () => sql.Request) => Promise<T>): Promise<T> {
    const pool = await connect(database);
    try {
      const tx = new sql.Transaction(pool);
      await tx.begin();
      try {
        const request = () => new sql.Request(tx);
        const result = await fn(executor(request), request);
        await tx.commit();
        return result;
      } catch (err) {
        await tx.rollback().catch(() => {});
        throw err;
      }
    } finally {
      await pool.close().catch(() => {});
    }
  }

  function run<T>(database: string, fn: (q: <R>(sql: string, params?: Param[]) => Promise<R[]>) => Promise<T>) {
    return session(database, false, (exec) => fn(async <R>(sql: string, params: Param[] = []) => (await exec(sql, params)).rows as R[]));
  }

  /** Une connexion à `master` pour plusieurs lots, avec le délai de la connexion. */
  async function serverSession<T>(fn: (request: () => sql.Request) => Promise<T>): Promise<T> {
    const pool = await connect('master');
    try {
      return await fn(() => pool.request());
    } finally {
      await pool.close().catch(() => {});
    }
  }

  const importWrapper: Sql['importWrapper'] = async (exec, ref, columns) => {
    const table = dialect.table(ref);
    const { rows } = await exec('select name from sys.identity_columns where object_id = object_id(@p1)', [table]);
    if (!rows.some((r) => columns.includes(r.name as string))) return (insert) => insert;
    // Dans le même lot : le réglage ne survivrait pas à l'instruction paramétrée.
    return (insert) => `set identity_insert ${table} on; ${insert}; set identity_insert ${table} off`;
  };
  /** La requête en cours est annulée quand `signal` s'interrompt. */
  const interruptible = <T>(database: string, signal: AbortSignal, fn: (exec: Exec) => Promise<T>) => {
    let current: sql.Request | undefined;
    return withPool(database, (pool) => {
      const exec = executor(() => (current = pool.request()));
      return cancellable(signal, () => current?.cancel(), () => fn(exec));
    });
  };
  /** Les lignes sont lues au rythme de qui les consomme. */
  async function* cursor(database: string, statement: string, params: Param[]) {
    const pool = await connect(database);
    const request = pool.request();
    let complete = false;
    try {
      params.forEach((value, i) => request.input(`p${i + 1}`, value));
      const rows = request.toReadableStream({ highWaterMark: BATCH });
      void request.query(statement);
      let batch: Record<string, unknown>[] = [];
      for await (const row of rows) {
        batch.push(row as Record<string, unknown>);
        if (batch.length < BATCH) continue;
        yield batch;
        batch = [];
      }
      if (batch.length) yield batch;
      complete = true;
    } finally {
      if (!complete) request.cancel();
      await pool.close().catch(() => {});
    }
  }
  const source = { cursor, dialect, session, transaction, describe: describeWith, importWrapper, interruptible };

  const admin = sqlAdmin({
    engine: 'mssql',
    query: <R>(database: string, text: string, params: Param[] = []) =>
      session(database || 'master', false, async (exec) => (await exec(text, params)).rows as R[]),
    async run(database, statements, atomic) {
      const run = async (request: () => sql.Request) => {
        // batch() et non query() : CREATE VIEW doit être seul dans son lot.
        for (const statement of statements) await request().batch(statement);
      };
      if (atomic) return transaction(database || 'master', (_exec, request) => run(request));
      const pool = await connect(database || 'master');
      try {
        await run(() => pool.request());
      } finally {
        await pool.close().catch(() => {});
      }
    },
  });

  return {
    ...sqlData(source),
    ...sqlBuilder(source),
    planAdmin: admin,
    importRows: sqlImport(source),

    listUsers: () =>
      run('', async (q) =>
        (await q<{ n: string; d: boolean; a: number }>(
          `select name as n, is_disabled as d, is_srvrolemember('sysadmin', name) as a from sys.server_principals
            where type = 'S' and name not like '##%' order by 1`,
        )).map((r) => ({ username: r.n, details: [r.a === 1 && 'sysadmin', r.d && 'disabled'].filter(Boolean).join(', ') })),
      ),

    async runQuery(database, text, { maxRows, signal }) {
      const pool = await connect(database);
      try {
        const request = pool.request();
        return await cancellable(signal, () => request.cancel(), () => execute(request, text, maxRows));
      } finally {
        await pool.close().catch(() => {});
      }
    },

    serverBackup: mssqlBackup((fn) => serverSession(fn)),

    async explain(database, text, signal) {
      const statement = explainable(text);
      // La transaction retient la connexion : le réglage doit précéder l'instruction sur la même.
      return transaction(database, async (_exec, request) => {
        await request().batch('set showplan_xml on');
        try {
          const current = request();
          const result = await cancellable(signal, () => current.cancel(), () => current.batch(statement));
          const plans = (result.recordsets as unknown as Record<string, string>[][]).flatMap((set) => set.map((row) => Object.values(row)[0]!));
          return { nodes: plans.flatMap(mssqlPlan), raw: plans.join('\n') };
        } finally {
          await request().batch('set showplan_xml off');
        }
      });
    },

    server: {
      databases: () =>
        run('', async (q) => {
          const found = await q<{ n: string; system: number; size: string | null }>(
            `select d.name as n, case when d.database_id <= 4 then 1 else 0 end as system,
                    (select sum(cast(f.size as bigint)) * 8192 from sys.master_files f where f.database_id = d.database_id) as size
               from sys.databases d where d.state = 0 order by 1`,
          );
          const result = [];
          for (const [i, d] of found.entries()) {
            // Une base à laquelle le compte n'a pas accès reste listée, sans nombre de tables.
            const tables = i < TABLE_COUNT_MAX
              ? await q<{ n: number }>(`select count(*) as n from ${quote(d.n)}.sys.tables`).then((r) => r[0]!.n, () => null)
              : null;
            result.push({ name: d.n, size: numberOrNull(d.size), tables, system: d.system === 1 });
          }
          return result;
        }),

      info: () =>
        run('', async (q) => {
          const [server] = await q<{ version: string; edition: string; host: string; max: number; state: number }>(
            `select cast(serverproperty('ProductVersion') as nvarchar(64)) as version,
                    cast(serverproperty('Edition') as nvarchar(128)) as edition,
                    cast(serverproperty('MachineName') as nvarchar(128)) as host,
                    @@max_connections as max, has_perms_by_name(null, null, 'VIEW SERVER STATE') as state`,
          );
          // Sans ce droit, les vues dynamiques ne montrent que la session courante.
          const [state] = server!.state === 1
            ? await q<{ uptime: number; connections: number }>(
                `select datediff(second, sqlserver_start_time, sysdatetime()) as uptime,
                        (select count(*) from sys.dm_exec_sessions where is_user_process = 1) as connections
                   from sys.dm_os_sys_info`,
              )
            : [];
          return {
            version: server!.version, edition: server!.edition, host: server!.host,
            uptime: state?.uptime ?? null, connections: state?.connections ?? null, maxConnections: server!.max,
          };
        }),

      sessions: () =>
        run('', async (q) =>
          (await q<{ id: number; u: string; d: string | null; client: string | null; status: string; ms: number; query: string | null }>(
            `select r.session_id as id, s.login_name as u, db_name(r.database_id) as d, s.host_name as client,
                    r.status, r.total_elapsed_time as ms, t.text as query
               from sys.dm_exec_requests r join sys.dm_exec_sessions s on s.session_id = r.session_id
               outer apply sys.dm_exec_sql_text(r.sql_handle) t
              where s.is_user_process = 1 and r.session_id <> @@spid order by r.total_elapsed_time desc`,
          )).map((r) => ({
            id: String(r.id), user: r.u, database: r.d ?? '', client: r.client ?? '',
            status: r.status, seconds: Math.floor(r.ms / 1000), query: r.query ?? '',
          })),
        ),

      async kill(id) {
        const session = sessionId(id);
        await run('', (q) => q(`kill ${session}`));
      },
    },

    schema: (database) =>
      session(database, false, async (exec) => {
        const { rows } = await exec(
          `select schema_name(o.schema_id) as s, o.name as n, case when o.type = 'V' then 1 else 0 end as [view], o.object_id as id
             from sys.objects o where o.type in ('U','V') and o.is_ms_shipped = 0 order by 1, 2`,
        );
        const ids = new Map(rows.map((r) => [JSON.stringify([r.s, r.n]), Number(r.id)]));
        const id = (ref: { schema?: string; name: string }) => ids.get(JSON.stringify([ref.schema, ref.name]))!;
        return readSchema(rows as unknown as CatalogObject[], async () => {
          const describe = await catalog(exec);
          return (ref) => describe(id(ref), ref.schema!);
        });
      }),

    tableStats: (database) =>
      run(database, async (q) => {
        const pages = (indexes: string) =>
          `(select sum(a.used_pages) * 8192 from sys.partitions p join sys.allocation_units a on a.container_id = p.partition_id
             where p.object_id = o.object_id and p.index_id ${indexes})`;
        const found = await q<{ s: string; n: string; view: number; r: string | null; size: string | null; ix: string | null }>(
          `select schema_name(o.schema_id) as s, o.name as n, case when o.type = 'V' then 1 else 0 end as [view],
                  (select sum(p.rows) from sys.partitions p where p.object_id = o.object_id and p.index_id in (0, 1)) as r,
                  ${pages('in (0, 1)')} as size, ${pages('> 1')} as ix
             from sys.objects o where o.type in ('U','V') order by 1, 2`,
        );
        return found.map((o) => ({
          schema: o.s,
          name: o.n,
          kind: o.view === 1 ? 'view' as const : 'table' as const,
          rows: o.view === 1 ? null : numberOrNull(o.r),
          size: o.view === 1 ? null : numberOrNull(o.size),
          indexSize: o.view === 1 ? null : Number(o.ix ?? 0),
        }));
      }),

    listColumns: (database) =>
      run(database, async (q) =>
        toTables(
          await q(
            `select top 20000 schema_name(o.schema_id) as s, o.name as t, c.name as c, type_name(c.user_type_id) as y
               from sys.objects o join sys.columns c on c.object_id = o.object_id
              where o.type in ('U','V') order by 1, 2, c.column_id`,
          ),
        ),
      ),

    // Une connexion gardée ne dirait rien d'un mot de passe changé depuis.
    test: async () => {
      await drainServer(config);
      return run('', async (q) => (await q<{ v: string }>("select cast(serverproperty('ProductVersion') as nvarchar(64)) as v"))[0]!.v);
    },

    listDatabases: () => run('', async (q) => (await q<{ n: string }>('select name as n from sys.databases where state = 0 order by 1')).map((r) => r.n)),

    listSchemas: (database) =>
      run(database, async (q) =>
        (await q<{ n: string }>(
          "select name as n from sys.schemas where schema_id < 16384 and name not in ('guest','sys','INFORMATION_SCHEMA') order by 1",
        )).map((r) => r.n),
      ),

    listObjects: (database, schema = 'dbo') =>
      run(database, (q) =>
        q(
          `select o.name, case when o.type = 'V' then 'view' else 'table' end as kind
             from sys.objects o where o.schema_id = schema_id(@p1) and o.type in ('U','V') order by 1`,
          [schema],
        ),
      ),

    describe: (ref) => session(ref.database, false, (exec) => describeWith(exec, ref)),
  };
}

function formatType(type: string, len: number, precision: number, scale: number): string {
  if (['nvarchar', 'nchar'].includes(type)) return `${type}(${len === -1 ? 'max' : len / 2})`;
  if (['varchar', 'char', 'varbinary', 'binary'].includes(type)) return `${type}(${len === -1 ? 'max' : len})`;
  if (['decimal', 'numeric'].includes(type)) return `${type}(${precision},${scale})`;
  return type;
}
