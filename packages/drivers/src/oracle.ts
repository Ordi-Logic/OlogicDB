import oracledb from 'oracledb';
import type { ColumnInfo, KeyInfo, ObjectDescription } from '@ologicdb/shared';
import { quoting, sqlAdmin } from './adminSql';
import { sqlBuilder } from './builder';
import { groupBy } from './group';
import { oracleBackup } from './oracleBackup';
import { explainable, oraclePlan, type OraclePlanRow } from './plan';
import { drainServer, reuse } from './pool';
import { cancellable, collector, numberOrNull, queryTimeout, sessionId, toTables } from './run';
import { readSchema, type CatalogObject } from './schema';
import { sqlData, sqlImport, type Dialect, type Exec, type Param, type Sql } from './sql';
import { BATCH, DataError, NotFoundError, TIMEOUT_MS, type Adapter, type ConnectionConfig, type ObjectRef, type RawSet, type RawValue } from './types';

const quote = quoting.oracle;
const BINARY = /^(blob|raw|long raw|long|bfile|object)\b/i;
const NUMERIC = /^(number|integer|float|binary_float|binary_double|numeric|bigint)\b/i;

/** Ce que le pilote convertirait avec perte, ou ne sait pas rendre, est converti en texte par le serveur. */
function selectAs(id: string, type: string): string {
  if (/^(date|timestamp|interval)/i.test(type)) return `to_char(${id})`;
  if (/^(rowid|urowid)/i.test(type)) return `rowidtochar(${id})`;
  if (/^xmltype/i.test(type)) return `xmlserialize(content ${id} as clob)`;
  if (/^json/i.test(type)) return `json_serialize(${id} returning clob)`;
  if (/^object /i.test(type)) return `case when ${id} is not null then '[${type.slice(7).replaceAll("'", "''")}]' end`;
  return id;
}

/** Les nombres arrivent en texte exact : seuls ceux qu'un nombre JavaScript redit à l'identique sont convertis. */
function exact(value: string): number | string {
  // Oracle écrit `.5` pour un demi.
  const text = value.replace(/^(-?)\./, '$10.');
  const n = Number(text);
  return Number.isFinite(n) && String(n) === text ? n : text;
}

const dialect: Dialect = {
  quote,
  // Nommés : un paramètre repris deux fois dans une requête ne compte qu'une fois.
  param: (n) => `:p${n}`,
  table: ({ database, name }) => `${quote(database)}.${quote(name)}`,
  like: (column, param) => `lower(${column}) like lower(${param}) escape '\\'`,
  likeSpecials: /[\\%_]/g,
  select: selectAs,
  decode: (value, c) => (typeof value === 'string' && NUMERIC.test(c.type) ? exact(value) : (value as RawValue)),
  readOnly: (c) => BINARY.test(c.type),
  paginate: (order, limit, offset) => `${order ? ` order by ${order}` : ''} offset ${offset} rows fetch next ${limit} rows only`,
  insertDefaults: (table, columns) => `insert into ${table} (${columns[0]}) values (default)`,
  // `values (…), (…)` n'existe qu'à partir de 23ai : un bloc envoie les lignes en un aller-retour.
  insertMany: (table, columns, tuples) => `begin ${tuples.map((t) => `insert into ${table} (${columns.join(', ')}) values ${t};`).join(' ')} end;`,
};

/** Les valeurs paramétrées `:p1`, `:p2`… ; les booléens ne sont admis en SQL qu'à partir de 23ai. */
const binds = (params: Param[]) => Object.fromEntries(params.map((v, i) => [`p${i + 1}`, typeof v === 'boolean' ? Number(v) : v]));

/** Types lus en texte (ou en octets), pour ne rien perdre. */
const fetchTypeHandler = ({ dbType }: { dbType?: unknown }) => {
  if (([oracledb.DB_TYPE_NUMBER, oracledb.DB_TYPE_CLOB, oracledb.DB_TYPE_NCLOB] as unknown[]).includes(dbType)) {
    return { type: oracledb.STRING };
  }
  return dbType === oracledb.DB_TYPE_BLOB ? { type: oracledb.BUFFER } : undefined;
};

/** Valeur d'une requête saisie, dont les types ne sont pas connus d'avance. */
function raw(value: unknown, type: unknown): RawValue {
  if (value === null || value === undefined) return null;
  // Avec fuseau, le pilote ne garde que l'instant : il est donné en temps universel, et le dit.
  if (value instanceof Date && type === oracledb.DB_TYPE_TIMESTAMP_TZ) return value.toISOString().replace('T', ' ').replace('Z', ' +00:00');
  if (value instanceof Date) {
    // Le pilote lit une date sans fuseau comme une heure locale.
    const pad = (n: number, size = 2) => String(n).padStart(size, '0');
    const day = `${pad(value.getFullYear(), 4)}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
    const time = `${pad(value.getHours())}:${pad(value.getMinutes())}:${pad(value.getSeconds())}`;
    return `${day} ${time}${value.getMilliseconds() ? `.${pad(value.getMilliseconds(), 3)}` : ''}`;
  }
  if (type === oracledb.DB_TYPE_NUMBER) return exact(String(value));
  if (type === oracledb.DB_TYPE_INTERVAL_DS) {
    const i = value as Record<'days' | 'hours' | 'minutes' | 'seconds' | 'fseconds', number>;
    const parts = [i.days, i.hours, i.minutes, i.seconds, i.fseconds];
    const [days, hours, minutes, seconds, nanos] = parts.map(Math.abs) as [number, number, number, number, number];
    const two = (n: number) => String(n).padStart(2, '0');
    return `${parts.some((n) => n < 0) ? '-' : '+'}${days} ${two(hours)}:${two(minutes)}:${two(seconds)}${nanos ? `.${String(nanos).padStart(9, '0').replace(/0+$/, '')}` : ''}`;
  }
  if (type === oracledb.DB_TYPE_INTERVAL_YM) {
    const { years, months } = value as { years: number; months: number };
    return `${years < 0 || months < 0 ? '-' : '+'}${Math.abs(years)}-${Math.abs(months)}`;
  }
  if (Buffer.isBuffer(value) || ['string', 'number', 'boolean'].includes(typeof value)) return value as RawValue;
  return JSON.stringify(value);
}

/** Une instruction SQL ne porte pas son `;` ; un bloc PL/SQL en a besoin. */
export function oracleStatement(text: string): string {
  const trimmed = text.trim().replace(/\n\s*\/$/, '').trim();
  const code = trimmed.replace(/^(\s+|--[^\n]*(\n|$)|\/\*[\s\S]*?\*\/)+/, '');
  const block = /^(begin|declare|create\s+(or\s+replace\s+)?((non)?editionable\s+)?(procedure|function|package|trigger|type))\b/i.test(code);
  return block ? trimmed : trimmed.replace(/[\s;]+$/, '');
}

const executor =
  (connection: oracledb.Connection, autoCommit: boolean): Exec =>
  async (text, params = []) => {
    const result = await connection.execute<Record<string, unknown>>(text, binds(params), {
      outFormat: oracledb.OUT_FORMAT_OBJECT,
      autoCommit,
      fetchTypeHandler,
    });
    return { rows: result.rows ?? [], affected: result.rowsAffected ?? 0 };
  };

const query = (exec: Exec) => async <R>(sql: string, params: Param[] = []) => (await exec(sql, params)).rows as R[];

interface CatalogColumn {
  name: string;
  type: string;
  owner: string | null;
  len: number;
  chars: number;
  unit: string | null;
  prec: string | null;
  scale: string | null;
  nullable: 'Y' | 'N';
  def: string | null;
  identity: 'YES' | 'NO';
}

function formatType({ type, owner, len, chars, unit, prec, scale }: CatalogColumn): string {
  if (owner && !['XMLTYPE', 'JSON'].includes(type)) return `OBJECT ${type}`;
  if (type === 'NUMBER') {
    if (prec !== null) return Number(scale) ? `NUMBER(${prec},${scale})` : `NUMBER(${prec})`;
    return scale === null ? 'NUMBER' : 'INTEGER';
  }
  if (['VARCHAR2', 'CHAR'].includes(type)) return unit === 'C' ? `${type}(${chars} CHAR)` : `${type}(${len})`;
  if (['NVARCHAR2', 'NCHAR'].includes(type)) return `${type}(${chars})`;
  if (type === 'RAW') return `RAW(${len})`;
  if (type === 'FLOAT') return `FLOAT(${prec})`;
  return type;
}

/**
 * Colonnes, index et clés d'un objet, ou de tout un schéma : le catalogue d'Oracle est lent,
 * il n'est donc pas interrogé table par table pour le lire en entier.
 */
async function catalog(exec: Exec, database: string, name?: string): Promise<(table: string) => ObjectDescription> {
  const q = query(exec);
  const at = name === undefined ? [database] : [database, name];
  const only = (column: string) => (name === undefined ? '' : ` and ${column} = :p2`);

  // `data_default` est un LONG : il ne se manipule pas en SQL.
  const found = await q<CatalogColumn & { table: string }>(
    `select table_name as "table", column_name as "name", data_type as "type", data_type_owner as "owner", data_length as "len",
            char_length as "chars", char_used as "unit", data_precision as "prec", data_scale as "scale",
            nullable as "nullable", data_default as "def", identity_column as "identity"
       from all_tab_columns where owner = :p1${only('table_name')} order by table_name, column_id`,
    at,
  );

  const keyRows = await q<{ table: string; name: string; kind: string; col: string | null; check: string | null; refSchema: string | null; refTable: string | null; refColumn: string | null; index: string | null }>(
    `select c.table_name as "table", c.constraint_name as "name", c.constraint_type as "kind", cc.column_name as "col", c.search_condition_vc as "check",
            r.owner as "refSchema", r.table_name as "refTable", rc.column_name as "refColumn", c.index_name as "index"
       from all_constraints c
       left join all_cons_columns cc on cc.owner = c.owner and cc.constraint_name = c.constraint_name
       left join all_constraints r on r.owner = c.r_owner and r.constraint_name = c.r_constraint_name
       left join all_cons_columns rc on rc.owner = r.owner and rc.constraint_name = r.constraint_name and rc.position = cc.position
      where c.owner = :p1${only('c.table_name')} and c.constraint_type in ('P', 'U', 'R', 'C')
      order by c.constraint_name, cc.position`,
    at,
  );
  // Une colonne d'index décroissante est une expression : `"nom"`.
  // La clé primaire désigne son index : il est relevé avec les contraintes.
  const indexRows = await q<{ table: string; name: string; col: string; position: number; uniqueness: string }>(
    `select i.table_name as "table", i.index_name as "name", c.column_name as "col", c.column_position as "position",
            i.uniqueness as "uniqueness"
       from all_indexes i
       join all_ind_columns c on c.index_owner = i.owner and c.index_name = i.index_name
      where i.table_owner = :p1${only('i.table_name')} and i.index_type <> 'LOB'
      order by i.index_name, c.column_position`,
    at,
  );
  // Une colonne d'index décroissante est une expression, `"nom"` : lue seulement s'il y en a (coûteux).
  const expressions = new Map(
    indexRows.some((r) => r.col.startsWith('SYS_NC'))
      ? (
          await q<{ name: string; position: number; expression: string }>(
            `select index_name as "name", column_position as "position", column_expression as "expression"
               from all_ind_expressions where table_owner = :p1${only('table_name')}`,
            at,
          )
        ).map((e) => [JSON.stringify([e.name, Number(e.position)]), e.expression] as const)
      : [],
  );
  const kinds: Record<string, KeyInfo['kind']> = { P: 'primary', U: 'unique', R: 'foreign', C: 'check' };
  const byTable = <R extends { table: string }>(rows: R[]) => {
    const map = new Map<string, R[]>();
    for (const row of rows) {
      const list = map.get(row.table);
      if (list) list.push(row);
      else map.set(row.table, [row]);
    }
    return map;
  };
  const byColumn = byTable(found);
  const byKey = byTable(keyRows);
  const byIndex = byTable(indexRows);

  return (table) => {
    const keys = groupBy<(typeof keyRows)[number], KeyInfo>(
      // `not null` est enregistré comme une contrainte de contrôle : la colonne le dit déjà.
      (byKey.get(table) ?? []).filter((r) => !(r.kind === 'C' && /^"[^"]+" IS NOT NULL$/.test(r.check ?? ''))),
      (r) => r.name,
      (r) => ({
        name: r.name,
        kind: kinds[r.kind]!,
        columns: [],
        ...(r.refTable ? { ...(r.refSchema !== database ? { refSchema: r.refSchema! } : {}), refTable: r.refTable, refColumns: [] } : {}),
      }),
      (acc, r) => {
        if (r.col) acc.columns.push(r.col);
        if (r.refColumn) acc.refColumns?.push(r.refColumn);
      },
    );

    const primary = new Set(keys.find((k) => k.kind === 'primary')?.columns);
    const columns: ColumnInfo[] = (byColumn.get(table) ?? []).map((c) => {
      const identity = c.identity === 'YES';
      const value = c.def?.trim();
      return {
        name: c.name,
        type: formatType(c),
        nullable: c.nullable === 'Y',
        // Une valeur par défaut retirée reste écrite `null` au catalogue.
        default: identity || !value || /^null$/i.test(value) ? null : value,
        primaryKey: primary.has(c.name),
        ...(identity ? { autoIncrement: true } : {}),
      };
    });

    const primaryIndex = (byKey.get(table) ?? []).find((r) => r.kind === 'P')?.index;
    const indexes = groupBy(
      byIndex.get(table) ?? [],
      (r) => r.name,
      (r) => ({ name: r.name, columns: [] as string[], unique: r.uniqueness === 'UNIQUE', primary: r.name === primaryIndex }),
      (acc, r) => {
        const expression = expressions.get(JSON.stringify([r.name, Number(r.position)]));
        acc.columns.push(expression === undefined ? r.col : (/^"([^"]+)"$/.exec(expression)?.[1] ?? '(expression)'));
      },
    );
    return { columns, indexes, keys };
  };
}

async function describeWith(exec: Exec, { database, name }: ObjectRef): Promise<ObjectDescription> {
  const [object] = await query(exec)(
    `select 1 as "x" from all_objects where owner = :p1 and object_name = :p2 and object_type in ('TABLE', 'VIEW')`,
    [database, name],
  );
  if (!object) throw new NotFoundError(name);
  return (await catalog(exec, database, name))(name);
}

export function oracle(config: ConnectionConfig): Adapter {
  /** `schema` : schéma dans lequel résoudre les noms non qualifiés ; vide : celui du compte. */
  async function connect(schema: string) {
    const host = config.host.includes(':') && !config.host.startsWith('[') ? `[${config.host}]` : config.host;
    const connection = await oracledb.getConnection({
      user: config.username,
      password: config.password,
      connectString: `${config.tls ? 'tcps://' : ''}${host}:${config.port ?? 1521}/${config.database}`,
      connectTimeout: TIMEOUT_MS / 1000,
      ...(config.tls ? { sslServerDNMatch: config.tlsVerify } : {}),
    });
    try {
      connection.callTimeout = queryTimeout(config);
      // Le texte des dates et des nombres ne doit pas dépendre de la langue du serveur.
      await connection.execute(
        `alter session set nls_date_format = 'YYYY-MM-DD HH24:MI:SS' nls_timestamp_format = 'YYYY-MM-DD HH24:MI:SS.FF'
           nls_timestamp_tz_format = 'YYYY-MM-DD HH24:MI:SS.FF TZH:TZM' nls_numeric_characters = '.,'`,
      );
      if (schema) await connection.execute(`alter session set current_schema = ${quote(schema)}`);
    } catch (err) {
      await connection.close().catch(() => {});
      throw err;
    }
    return connection;
  }

  async function open<T>(schema: string, fn: (connection: oracledb.Connection) => Promise<T>): Promise<T> {
    const connection = await connect(schema);
    try {
      return await fn(connection);
    } finally {
      // La fermeture annule ce qui n'a pas été validé.
      await connection.close().catch(() => {});
    }
  }

  const session: Sql['session'] = (database, write, fn) => {
    const use = (c: oracledb.Connection) => fn(executor(c, write));
    if (write) return open(database, use);
    const pooled = {
      open: () => connect(database),
      alive: (c: oracledb.Connection) => c.ping(),
      close: (c: oracledb.Connection) => c.close(),
    };
    return reuse(config, database, pooled, use);
  };

  const transaction: Sql['transaction'] = (database, fn) =>
    open(database, async (connection) => {
      try {
        const result = await fn(executor(connection, false));
        await connection.commit();
        return result;
      } catch (err) {
        await connection.rollback().catch(() => {});
        throw err;
      }
    });

  const run = <T>(fn: (q: <R>(sql: string, params?: Param[]) => Promise<R[]>) => Promise<T>) =>
    session('', false, (exec) => fn(query(exec)));

  /** Les vues d'administration ne sont pas ouvertes à tous les comptes. */
  const permitted = <T>(found: Promise<T>): Promise<T | null> => found.catch(() => null);

  const interruptible = <T>(database: string, signal: AbortSignal, fn: (exec: Exec) => Promise<T>) =>
    open(database, (c) => cancellable(signal, () => c.break(), () => fn(executor(c, false))));
  async function* cursor(database: string, statement: string, params: Param[]) {
    const connection = await connect(database);
    try {
      const { resultSet } = await connection.execute<Record<string, unknown>>(statement, binds(params), {
        outFormat: oracledb.OUT_FORMAT_OBJECT,
        resultSet: true,
        fetchTypeHandler,
      });
      for (;;) {
        const rows = await resultSet!.getRows(BATCH);
        if (!rows.length) break;
        yield rows;
      }
      await resultSet!.close();
    } finally {
      await connection.close().catch(() => {});
    }
  }
  const source = { cursor, dialect, session, transaction, describe: describeWith, interruptible };

  const admin = sqlAdmin({
    engine: 'oracle',
    query: <R>(database: string, text: string, params: Param[] = []) =>
      session(database, false, async (exec) => (await exec(text, params)).rows as R[]),
    run: (database, statements) =>
      open(database, async (connection) => {
        for (const statement of statements) await connection.execute(statement, {}, { autoCommit: true });
      }),
  });

  /** Tables et vues du schéma `:p1` ; `all_objects` est bien plus lente. */
  const objects = `select owner, table_name as object_name, 'TABLE' as object_type from all_tables
      where owner = :p1 and nested = 'NO' and secondary = 'N' and dropped = 'NO' and (iot_type is null or iot_type = 'IOT')
     union all
    select owner, view_name, 'VIEW' from all_views where owner = :p1`;

  return {
    ...sqlData(source),
    ...sqlBuilder(source),
    planAdmin: admin,
    importRows: sqlImport(source),

    listUsers: () =>
      run(async (q) => {
        // Les comptes sans authentification sont les « bases » créées par OlogicDB.
        const found =
          (await permitted(
            q<{ n: string; status: string; dba: number }>(
              `select u.username as "n", u.account_status as "status",
                      (select count(*) from dba_role_privs r where r.grantee = u.username and r.granted_role = 'DBA') as "dba"
                 from dba_users u
                where u.authentication_type <> 'NONE' and (u.oracle_maintained = 'N' or u.username in ('SYSTEM', user)) order by 1`,
            ),
          )) ??
          (await q<{ n: string; status?: string; dba?: number }>(
            `select username as "n" from all_users where oracle_maintained = 'N' or username = user order by 1`,
          ));
        return found.map((u) => ({
          username: u.n,
          details: [Number(u.dba) > 0 && 'DBA', u.status && u.status !== 'OPEN' && u.status.toLowerCase()].filter(Boolean).join(', '),
        }));
      }),

    runQuery: (database, text, { maxRows, signal }) =>
      open(database, (connection) =>
        cancellable(
          signal,
          () => connection.break(),
          async (): Promise<RawSet[]> => {
            // Le pilote renomme les colonnes homonymes (`id_1`) : leurs noms sont relevés avant.
            const names: string[] = [];
            const result = await connection.execute<unknown[]>(oracleStatement(text), [], {
              outFormat: oracledb.OUT_FORMAT_ARRAY,
              autoCommit: true,
              resultSet: true,
              fetchTypeHandler: (column) => {
                names.push(column.name);
                return fetchTypeHandler(column);
              },
            });
            const rows = result.resultSet;
            if (!rows) return [{ columns: [], rows: [], truncated: false, affected: result.rowsAffected ?? 0 }];
            const meta = result.metaData!;
            const collect = collector(maxRows);
            const set = collect.set(meta.map((c, i) => names[i] ?? c.name));
            try {
              let row: unknown[] | undefined;
              while (!set.truncated && (row = await rows.getRow())) collect.add(set, row.map((v, i) => raw(v, meta[i]!.dbType)));
            } finally {
              await rows.close();
            }
            return [set];
          },
        ),
      ),

    serverBackup: oracleBackup((fn) => open('', fn)),

    async explain(database, text, signal) {
      const statement = explainable(text);
      return open(database, (connection) =>
        cancellable(
          signal,
          () => connection.break(),
          async () => {
            const exec = executor(connection, false);
            try {
              await exec(`explain plan set statement_id = 'ologicdb' for ${statement}`);
              const rows = await query(exec)<OraclePlanRow>(
                `select id as "id", parent_id as "parent", operation as "operation", options as "options",
                        object_name as "object", object_type as "type", cardinality as "rows", cost as "cost"
                   from plan_table where statement_id = 'ologicdb' order by id`,
              );
              const lines = await query(exec)<{ line: string }>(
                `select plan_table_output as "line" from table(dbms_xplan.display('PLAN_TABLE', 'ologicdb', 'TYPICAL'))`,
              );
              const number = (v: unknown) => (v === null ? null : Number(v));
              return {
                nodes: oraclePlan(rows.map((r) => ({ ...r, id: Number(r.id), parent: number(r.parent), rows: number(r.rows), cost: number(r.cost) }))),
                raw: lines.map((l) => l.line).join('\n'),
              };
            } finally {
              await connection.rollback().catch(() => {});
            }
          },
        ),
      );
    },

    server: {
      databases: () =>
        run(async (q) => {
          const users = await q<{ n: string; system: string }>(
            `select username as "n", oracle_maintained as "system" from all_users
              where oracle_maintained = 'N' or username in ('SYSTEM', user) order by 1`,
          );
          const sizes = await permitted(q<{ n: string; size: string }>('select owner as "n", sum(bytes) as "size" from dba_segments group by owner'));
          const tables = await q<{ n: string; tables: string }>(`select owner as "n", count(*) as "tables" from all_tables
              where nested = 'NO' and secondary = 'N' and table_name not like 'BIN$%'
                and owner in (select username from all_users where oracle_maintained = 'N' or username in ('SYSTEM', user))
              group by owner`);
          const size = new Map(sizes?.map((r) => [r.n, Number(r.size)]));
          const count = new Map(tables.map((r) => [r.n, Number(r.tables)]));
          return users.map((u) => ({
            name: u.n,
            size: sizes ? (size.get(u.n) ?? 0) : null,
            tables: count.get(u.n) ?? 0,
            system: u.system === 'Y',
          }));
        }),

      info: () =>
        run(async (q) => {
          const [product] = await q<{ version: string; product: string }>(
            'select version_full as "version", product as "product" from product_component_version where rownum = 1',
          );
          const instance = await permitted(
            q<{ host: string; uptime: string }>(
              'select host_name as "host", round((sysdate - startup_time) * 86400) as "uptime" from v$instance',
            ),
          );
          const sessions = await permitted(
            q<{ used: string; max: string }>(
              `select (select count(*) from v$session where type = 'USER') as "used",
                      (select value from v$parameter where name = 'sessions') as "max" from dual`,
            ),
          );
          return {
            version: product!.version,
            edition: product!.product,
            host: instance?.[0]?.host ?? null,
            uptime: numberOrNull(instance?.[0]?.uptime),
            connections: numberOrNull(sessions?.[0]?.used),
            maxConnections: numberOrNull(sessions?.[0]?.max),
          };
        }),

      sessions: () =>
        run(async (q) =>
          (await q<{ id: string; u: string; d: string | null; client: string | null; status: string; seconds: string; query: string | null }>(
            `select s.sid as "id", s.username as "u", s.schemaname as "d", s.machine as "client", s.status as "status",
                    s.last_call_et as "seconds", q.sql_text as "query"
               from v$session s left join v$sql q on q.sql_id = s.sql_id and q.child_number = s.sql_child_number
              where s.type = 'USER' and s.status = 'ACTIVE' and s.sid <> sys_context('userenv', 'sid')
              order by s.last_call_et desc`,
          )).map((r) => ({
            id: String(r.id), user: r.u ?? '', database: r.d ?? '', client: r.client ?? '',
            status: r.status.toLowerCase(), seconds: Number(r.seconds), query: r.query ?? '',
          })),
        ),

      async kill(id) {
        const sid = sessionId(id);
        await run(async (q) => {
          const [found] = await q<{ serial: string }>('select serial# as "serial" from v$session where sid = :p1', [sid]);
          if (!found) throw new DataError('row_not_found');
          // Interrompt la requête seule : la session reste ouverte.
          await q(`alter system cancel sql '${sid}, ${Number(found.serial)}'`);
        });
      },
    },

    schema: (database) =>
      session(database, false, async (exec) => {
        const found = await query(exec)<CatalogObject>(
          `select object_name as "n", case when object_type = 'VIEW' then 1 else 0 end as "view"
             from (${objects}) order by object_name`,
          [database],
        );
        const described = await catalog(exec, database);
        return readSchema(found, async () => (ref) => described(ref.name));
      }),

    tableStats: (database) =>
      run(async (q) => {
        const found = await q<{ n: string; view: string; rows: string | null }>(
          `select o.object_name as "n", case when o.object_type = 'VIEW' then 1 else 0 end as "view", t.num_rows as "rows"
             from (${objects}) o left join all_tables t on t.owner = o.owner and t.table_name = o.object_name
            order by 1`,
          [database],
        );
        // `dba_segments` demande un droit ; chacun voit les siens dans `user_segments`.
        const [own] = await q<{ u: string }>('select user as "u" from dual');
        const segments = (view: string, owner: string) =>
          q<{ n: string; data: string; ix: string }>(
            `select n as "n", sum(data) as "data", sum(ix) as "ix" from (
               select segment_name as n, bytes as data, 0 as ix from ${view} where ${owner} and segment_type like 'TABLE%'
               union all
               select i.table_name, 0, s.bytes from ${view} s join all_indexes i on i.index_name = s.segment_name and i.table_owner = :p1
                 where ${owner.replace('owner', 's.owner')} and s.segment_type like 'INDEX%' and i.owner = :p1
             ) group by n`,
            [database],
          );
        const sizes =
          (await permitted(segments('dba_segments', 'owner = :p1'))) ??
          (own!.u === database ? await permitted(segments('user_segments', ':p1 is not null')) : null);
        const size = new Map(sizes?.map((r) => [r.n, r]));
        return found.map((o) => {
          const view = Number(o.view) === 1;
          return {
            name: o.n,
            kind: view ? 'view' as const : 'table' as const,
            rows: view ? null : numberOrNull(o.rows),
            size: view || !sizes ? null : Number(size.get(o.n)?.data ?? 0),
            indexSize: view || !sizes ? null : Number(size.get(o.n)?.ix ?? 0),
          };
        });
      }),

    listColumns: (database) =>
      run(async (q) =>
        toTables(
          await q(
            `select c.table_name as "t", c.column_name as "c", c.data_type as "y"
               from all_tab_columns c join (${objects}) o on o.owner = c.owner and o.object_name = c.table_name
              order by c.table_name, c.column_id fetch first 20000 rows only`,
            [database],
          ),
        ),
      ),

    // Une connexion gardée ne dirait rien d'un mot de passe changé depuis.
    test: async () => {
      await drainServer(config);
      return run(async (q) => (await q<{ v: string }>('select version_full as "v" from product_component_version where rownum = 1'))[0]!.v);
    },

    listDatabases: () =>
      run(async (q) =>
        (await q<{ n: string }>(`select username as "n" from all_users where oracle_maintained = 'N' or username in ('SYSTEM', user) order by 1`)).map((r) => r.n),
      ),

    listObjects: (database) =>
      run((q) =>
        q(
          `select object_name as "name", case when object_type = 'VIEW' then 'view' else 'table' end as "kind"
             from (${objects}) order by 1`,
          [database],
        ),
      ),

    describe: (ref) => session(ref.database, false, (exec) => describeWith(exec, ref)),
  };
}
