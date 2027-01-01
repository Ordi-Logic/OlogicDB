import mysql from 'mysql2/promise';
import { sqlBuilder } from './builder';
import { cancellable, collector, numberOrNull, queryTimeout, sessionId, toTables } from './run';
import type { ColumnInfo, KeyInfo, ObjectDescription } from '@ologicdb/shared';
import { bucket, groupBy } from './group';
import { sqlAdmin } from './adminSql';
import { explainable, mysqlPlan } from './plan';
import { drainServer, reuse } from './pool';
import { mysqlBackup } from './sqlBackup';
import { readSchema, type CatalogObject } from './schema';
import { inTransaction, sqlData, sqlImport, type Dialect, type Exec, type Param } from './sql';
import { BATCH, NotFoundError, TIMEOUT_MS, type Adapter, type ConnectionConfig, type ObjectRef, type RawSet, type RawValue } from './types';

const quote = (id: string) => `\`${id.replaceAll('`', '``')}\``;
const SYSTEM = ['information_schema', 'mysql', 'performance_schema', 'sys'];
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

function mysqlDefault(type: string, value: string, extra: string): string {
  if (/^current_timestamp/i.test(value)) return value;
  // Une expression : ses apostrophes arrivent échappées.
  if (extra.includes('DEFAULT_GENERATED')) return `(${value.replaceAll("\\'", "'")})`;
  if (/^(tinyint|smallint|mediumint|int|bigint|decimal|float|double|bit)/i.test(type)) return value;
  return dialect.literal!(value);
}

/** Colonnes, index et clés d'une table, ou de toute une base en trois requêtes. */
function cataloger(engine: ConnectionConfig['engine']) {
  return async (exec: Exec, database: string, name?: string): Promise<(table: string) => ObjectDescription> => {
    const q = async <R>(sql: string) => (await exec(sql, name === undefined ? [database] : [database, name])).rows as R[];
    const only = (column: string) => (name === undefined ? '' : ` and ${column} = ?`);
    const found = await q<{ table: string; name: string; type: string; nullable: string; def: string | null; k: string; extra: string }>(
      `select table_name as \`table\`, column_name as name, column_type as type, is_nullable as nullable, column_default as def, column_key as k, extra as extra
         from information_schema.columns where table_schema = ?${only('table_name')} order by table_name, ordinal_position`,
    );
    const stats = await q<{ table: string; name: string; col: string | null; nonUnique: number }>(
      `select table_name as \`table\`, index_name as name, column_name as col, non_unique as nonUnique
         from information_schema.statistics where table_schema = ?${only('table_name')} order by table_name, index_name, seq_in_index`,
    );
    const usage = await q<{ table: string; name: string; type: string; col: string; refSchema: string | null; refTable: string | null; refColumn: string | null }>(
      `select tc.table_name as \`table\`, tc.constraint_name as name, tc.constraint_type as type, k.column_name as col,
              k.referenced_table_schema as refSchema, k.referenced_table_name as refTable, k.referenced_column_name as refColumn
         from information_schema.table_constraints tc
         join information_schema.key_column_usage k
           on k.constraint_schema = tc.constraint_schema and k.constraint_name = tc.constraint_name
          and k.table_schema = tc.table_schema and k.table_name = tc.table_name
          -- Le catalogue compare sans la casse : « parent » prendrait les colonnes de « Parent ».
          and binary k.table_name = binary tc.table_name
        where tc.table_schema = ?${only('tc.table_name')} order by tc.table_name, tc.constraint_name, k.ordinal_position`,
    );
    // Rangées par nom exact : les comparaisons du catalogue ignorent parfois la casse.
    const byTable = <T extends { table: string }>(rows: T[]) => {
      const grouped = bucket(rows, (r) => r.table);
      return (table: string) => grouped.get(table) ?? [];
    };
    const columnsOf = byTable(found);
    const statsOf = byTable(stats);
    const usageOf = byTable(usage);

    return (table) => {
      const raw = columnsOf(table);
      if (!raw.length) throw new NotFoundError(table);
      const columns: ColumnInfo[] = raw.map((c) => {
        // MariaDB renvoie le texte 'NULL' pour l'absence de valeur par défaut.
        const value = engine === 'mariadb' && c.def === 'NULL' ? null : c.def;
        return {
          name: c.name,
          type: c.type,
          nullable: c.nullable === 'YES',
          default: value,
          primaryKey: c.k === 'PRI',
          ...(c.extra.includes('auto_increment') ? { autoIncrement: true } : {}),
          // MariaDB donne du SQL ; MySQL donne la valeur brute, à citer.
          ...(engine === 'mysql' && value !== null ? { defaultSql: mysqlDefault(c.type, value, c.extra) } : {}),
        };
      });

      const indexes = groupBy(
        statsOf(table),
        (r) => r.name,
        (r) => ({ name: r.name, columns: [] as string[], unique: !Number(r.nonUnique), primary: r.name === 'PRIMARY' }),
        (acc, r) => acc.columns.push(r.col ?? '(expression)'),
      );

      const kinds: Record<string, KeyInfo['kind']> = { 'PRIMARY KEY': 'primary', 'FOREIGN KEY': 'foreign', UNIQUE: 'unique' };
      const usageRows = usageOf(table);
      const keys = groupBy<(typeof usageRows)[number], KeyInfo>(
        usageRows,
        (r) => `${r.type}/${r.name}`,
        (r) => ({
          name: r.name,
          kind: kinds[r.type] ?? 'check',
          columns: [],
          ...(r.refTable ? { ...(r.refSchema && r.refSchema !== database ? { refSchema: r.refSchema } : {}), refTable: r.refTable, refColumns: [] } : {}),
        }),
        (acc, r) => {
          acc.columns.push(r.col);
          if (r.refColumn) acc.refColumns?.push(r.refColumn);
        },
      );
      return { columns, indexes, keys };
    };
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
  const catalog = cataloger(config.engine);
  const describe = async (exec: Exec, { database, name }: ObjectRef) => (await catalog(exec, database, name))(name);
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

  async function killQuery(conn: mysql.Connection) {
    const other = await connect();
    await other.query(`kill query ${Number(conn.threadId)}`).finally(() => other.end());
  }

  /** Le délai du pilote n'abandonne que l'attente : le serveur poursuivrait la requête. */
  function stopOnTimeout<T>(conn: mysql.Connection, query: Promise<T>): Promise<T> {
    return query.catch(async (err: { code?: string }) => {
      if (err.code === 'PROTOCOL_SEQUENCE_TIMEOUT') await killQuery(conn).catch(() => {});
      throw err;
    });
  }

  function executor(conn: mysql.Connection, raw: boolean): Exec {
    return async (sql, params = []) => {
      const [result] = await stopOnTimeout(conn, conn.query({
        sql,
        values: params,
        timeout,
        // Les colonnes de la grille sont aliasées _oN ; le catalogue garde les types natifs.
        ...(raw ? { typeCast: (field: mysql.TypeCastField, next: () => unknown) => (field.name.startsWith('_o') ? field.buffer() : next()) } : {}),
      }));
      return Array.isArray(result)
        ? { rows: result as Record<string, unknown>[], affected: 0 }
        : { rows: [], affected: result.affectedRows };
    };
  }

  async function withConnection<T>(database: string | undefined, fn: (conn: mysql.Connection) => Promise<T>): Promise<T> {
    const conn = await connect(database);
    try {
      return await fn(conn);
    } finally {
      await conn.end().catch(() => conn.destroy());
    }
  }

  /** La requête en cours est tuée par une seconde connexion quand `signal` s'interrompt. */
  function killable<T>(conn: mysql.Connection, signal: AbortSignal | undefined, run: () => Promise<T>) {
    return cancellable(signal, () => killQuery(conn), run);
  }

  const pooled = {
    open: () => connect(),
    alive: (conn: mysql.Connection) => conn.ping(),
    close: (conn: mysql.Connection) => conn.end().catch(() => conn.destroy()),
  };

  const session = <T>(_database: string, write: boolean, fn: (exec: Exec) => Promise<T>, raw = false) =>
    write
      ? withConnection(undefined, async (conn) => {
          // En mode non strict, le serveur tronquerait silencieusement une valeur invalide.
          await conn.query("set session sql_mode = concat(@@sql_mode, ',STRICT_ALL_TABLES')");
          return fn(executor(conn, raw));
        })
      : reuse(config, '', pooled, (conn) => fn(executor(conn, raw)));

  function run<T>(fn: (q: <R>(sql: string, params?: Param[]) => Promise<R[]>) => Promise<T>) {
    return session('', false, (exec) => fn(async <R>(sql: string, params: Param[] = []) => (await exec(sql, params)).rows as R[]));
  }

  /** MySQL garde les statistiques du catalogue 24 h en cache ; MariaDB n'a pas ce réglage. */
  function fresh<T>(fn: (q: <R>(sql: string, params?: Param[]) => Promise<R[]>) => Promise<T>) {
    return run(async (q) => {
      if (config.engine === 'mysql') await q('set session information_schema_stats_expiry = 0');
      return fn(q);
    });
  }

  const rawSession = <T>(database: string, write: boolean, fn: (exec: Exec) => Promise<T>) => session(database, write, fn, true);
  /** Les lignes sont lues au rythme de qui les consomme. */
  async function* cursor(_database: string, statement: string, params: Param[]) {
    const conn = await connect();
    let complete = false;
    // Le délai du pilote ne s'applique pas aux flux ; il ne vaut ici que jusqu'au premier paquet.
    let late = false;
    const deadline = setTimeout(() => {
      late = true;
      void killQuery(conn).catch(() => {});
    }, timeout);
    try {
      const raw = (conn as unknown as { connection: import('mysql2').Connection }).connection;
      const rows = raw.query({
        sql: statement,
        values: params,
        typeCast: (field: import('mysql2').TypeCastField, next: () => unknown) => (field.name.startsWith('_o') ? field.buffer() : next()),
      }).stream({ highWaterMark: BATCH });
      let batch: Record<string, unknown>[] = [];
      for await (const row of rows) {
        batch.push(row as Record<string, unknown>);
        if (batch.length < BATCH) continue;
        clearTimeout(deadline);
        yield batch;
        batch = [];
      }
      if (late) throw new Error(`Query timeout (${timeout / 1000} s)`);
      if (batch.length) yield batch;
      complete = true;
    } finally {
      clearTimeout(deadline);
      // Abandonnée en cours de route, la connexion a encore des lignes à recevoir.
      if (complete) await conn.end().catch(() => conn.destroy());
      else conn.destroy();
    }
  }

  const sql = {
    cursor, dialect, describe, session: rawSession, transaction: inTransaction(rawSession),
    interruptible: <T>(_database: string, signal: AbortSignal, fn: (exec: Exec) => Promise<T>) =>
      withConnection(undefined, (conn) => killable(conn, signal, () => fn(executor(conn, true)))),
  };

  const admin = sqlAdmin({
    engine: config.engine === 'mariadb' ? 'mariadb' : 'mysql',
    query: <R>(_database: string, text: string, params: Param[] = []) =>
      run(async (q) => q<R>(text, params)),
    // MySQL valide chaque instruction DDL : pas de transaction possible.
    // La base courante est nécessaire : la définition d'une vue nomme ses tables sans la préciser.
    async run(database, statements) {
      const conn = await connect(database);
      try {
        for (const statement of statements) await stopOnTimeout(conn, conn.query({ sql: statement, timeout }));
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

    runQuery: (database, text, { maxRows, signal }) =>
      withConnection(database, async (conn) => {
        // Le délai du pilote ne s'applique pas aux requêtes en flux : on tue la requête nous-mêmes.
        const deadline = AbortSignal.timeout(timeout);
        const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
        return killable(conn, stop, () => execute(conn, text, maxRows)).catch((err) => {
          if (deadline.aborted) throw new Error(`Query timeout (${timeout / 1000} s)`);
          throw err;
        });
      }),

    backup: mysqlBackup(config),

    async explain(database, text, signal) {
      const statement = explainable(text);
      // Une seule instruction par requête : le pilote n'active pas `multipleStatements`.
      return withConnection(database, async (conn) => {
        const [rows] = await killable(conn, signal, () => stopOnTimeout(conn, conn.query({ sql: `explain format=json ${statement}`, timeout })));
        const raw = String(Object.values((rows as Record<string, unknown>[])[0]!)[0]);
        return { nodes: mysqlPlan(JSON.parse(raw)), raw };
      });
    },

    server: {
      databases: () =>
        fresh(async (q) =>
          (await q<{ n: string; size: string | null; tables: string | null }>(
            `select s.schema_name as n, sum(t.data_length + t.index_length) as size,
                    sum(t.table_type not like '%VIEW') as tables
               from information_schema.schemata s left join information_schema.tables t on t.table_schema = s.schema_name
              group by s.schema_name order by 1`,
          )).map((d) => ({ name: d.n, size: Number(d.size ?? 0), tables: Number(d.tables ?? 0), system: SYSTEM.includes(d.n) })),
        ),

      info: () =>
        run(async (q) => {
          const [r] = await q<{ version: string; edition: string; host: string; max: number }>(
            'select version() as version, @@version_comment as edition, @@hostname as host, @@max_connections as max',
          );
          const status = await q<{ Variable_name: string; Value: string }>(
            "show global status where variable_name in ('Uptime', 'Threads_connected')",
          );
          const value = (name: string) => numberOrNull(status.find((s) => s.Variable_name === name)?.Value);
          return {
            version: r!.version, edition: r!.edition, host: r!.host,
            uptime: value('Uptime'), connections: value('Threads_connected'), maxConnections: Number(r!.max),
          };
        }),

      sessions: () =>
        run(async (q) =>
          (await q<{ id: number; u: string; d: string | null; client: string | null; status: string; seconds: number; query: string | null }>(
            `select id as id, user as u, db as d, host as client, concat_ws(', ', command, nullif(state, '')) as status,
                    time as seconds, info as query
               from information_schema.processlist
              where command not in ('Sleep', 'Daemon') and id <> connection_id() order by time desc`,
          )).map((r) => ({
            id: String(r.id), user: String(r.u), database: r.d ?? '', client: r.client ?? '',
            status: String(r.status), seconds: Number(r.seconds), query: r.query ?? '',
          })),
        ),

      async kill(id) {
        const thread = sessionId(id);
        await run((q) => q(`kill query ${thread}`));
      },
    },

    schema: (database) =>
      session(database, false, async (exec) => {
        const { rows } = await exec(
          `select table_name as n, table_type like '%VIEW' as view
             from information_schema.tables where table_schema = ? order by 1`,
          [database],
        );
        return readSchema(rows as unknown as CatalogObject[], async () => {
          const described = await catalog(exec, database);
          return (ref) => described(ref.name);
        });
      }),

    tableStats: (database) =>
      fresh(async (q) =>
        (await q<{ n: string; view: number; r: number | null; size: number | null; ix: number | null }>(
          `select table_name as n, table_type like '%VIEW' as view, table_rows as r, data_length as size, index_length as ix
             from information_schema.tables where table_schema = ? order by 1`,
          [database],
        )).map((o) => {
          const view = Number(o.view) === 1;
          return {
            name: o.n,
            kind: view ? 'view' as const : 'table' as const,
            rows: view ? null : numberOrNull(o.r),
            size: view ? null : numberOrNull(o.size),
            indexSize: view ? null : numberOrNull(o.ix),
          };
        }),
      ),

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

    // Une connexion gardée ne dirait rien d'un mot de passe changé depuis.
    test: async () => {
      await drainServer(config);
      return run(async (q) => (await q<{ v: string }>('select version() as v'))[0]!.v);
    },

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
