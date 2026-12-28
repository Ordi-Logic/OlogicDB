import sql from 'mssql';
import type { ColumnInfo, KeyInfo } from '@ologicdb/shared';
import { groupBy } from './group';
import { NotFoundError, TIMEOUT_MS, type Adapter, type ConnectionConfig } from './types';

export function mssql(config: ConnectionConfig): Adapter {
  type Query = <R>(text: string, params?: Record<string, string | number>) => Promise<R[]>;
  async function run<T>(database: string, fn: (q: Query) => Promise<T>): Promise<T> {
    const pool = new sql.ConnectionPool({
      server: config.host,
      port: config.port ?? 1433,
      user: config.username,
      password: config.password,
      database: database || config.database || 'master',
      connectionTimeout: TIMEOUT_MS,
      requestTimeout: TIMEOUT_MS,
      options: { encrypt: config.tls, trustServerCertificate: !config.tlsVerify },
      pool: { max: 1 },
    });
    pool.on('error', () => {});
    await pool.connect();
    try {
      return await fn(async <R>(text: string, params: Record<string, string | number> = {}) => {
        const request = pool.request();
        for (const [k, v] of Object.entries(params)) request.input(k, v);
        return (await request.query(text)).recordset as unknown as R[];
      });
    } finally {
      await pool.close().catch(() => {});
    }
  }

  return {
    test: () => run('', async (q) => (await q<{ v: string }>("select cast(serverproperty('ProductVersion') as nvarchar(64)) as v"))[0]!.v),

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
             from sys.objects o where o.schema_id = schema_id(@schema) and o.type in ('U','V') order by 1`,
          { schema },
        ),
      ),

    describe: ({ database, schema = 'dbo', name }) =>
      run(database, async (q) => {
        const [object] = await q<{ id: number }>(
          "select object_id as id from sys.objects where schema_id = schema_id(@schema) and name = @name and type in ('U','V')",
          { schema, name },
        );
        if (!object) throw new NotFoundError(name);
        const id = { id: object.id };

        const raw = await q<{ name: string; type: string; len: number; prec: number; scale: number; nullable: boolean; def: string | null; pk: number }>(
          `select c.name, t.name as type, c.max_length as len, c.precision as prec, c.scale, c.is_nullable as nullable,
                  d.definition as def,
                  case when exists(select 1 from sys.indexes i join sys.index_columns ic
                          on ic.object_id = i.object_id and ic.index_id = i.index_id
                        where i.object_id = c.object_id and i.is_primary_key = 1 and ic.column_id = c.column_id) then 1 else 0 end as pk
             from sys.columns c join sys.types t on t.user_type_id = c.user_type_id
             left join sys.default_constraints d on d.object_id = c.default_object_id
            where c.object_id = @id order by c.column_id`,
          id,
        );
        const columns: ColumnInfo[] = raw.map((c) => ({
          name: c.name,
          type: formatType(c.type, c.len, c.prec, c.scale),
          nullable: c.nullable,
          default: c.def,
          primaryKey: c.pk === 1,
        }));

        const indexRows = await q<{ name: string; col: string; unique: boolean; primary: boolean }>(
          `select i.name, c.name as col, i.is_unique as [unique], i.is_primary_key as [primary]
             from sys.indexes i
             join sys.index_columns ic on ic.object_id = i.object_id and ic.index_id = i.index_id and ic.is_included_column = 0
             join sys.columns c on c.object_id = ic.object_id and c.column_id = ic.column_id
            where i.object_id = @id and i.name is not null order by i.name, ic.key_ordinal`,
          id,
        );
        const indexes = groupBy(
          indexRows,
          (r) => r.name,
          (r) => ({ name: r.name, columns: [] as string[], unique: r.unique, primary: r.primary }),
          (acc, r) => acc.columns.push(r.col),
        );

        const keyRows = await q<{ name: string; kind: KeyInfo['kind']; col: string | null; refTable: string | null; refColumn: string | null }>(
          `select k.name, case k.type when 'PK' then 'primary' else 'unique' end as kind, c.name as col,
                  cast(null as sysname) as refTable, cast(null as sysname) as refColumn, ic.key_ordinal as o
             from sys.key_constraints k
             join sys.index_columns ic on ic.object_id = k.parent_object_id and ic.index_id = k.unique_index_id
             join sys.columns c on c.object_id = ic.object_id and c.column_id = ic.column_id
            where k.parent_object_id = @id
           union all
           select f.name, 'foreign', c.name, object_schema_name(f.referenced_object_id) + '.' + object_name(f.referenced_object_id),
                  rc.name, fc.constraint_column_id
             from sys.foreign_keys f
             join sys.foreign_key_columns fc on fc.constraint_object_id = f.object_id
             join sys.columns c on c.object_id = fc.parent_object_id and c.column_id = fc.parent_column_id
             join sys.columns rc on rc.object_id = fc.referenced_object_id and rc.column_id = fc.referenced_column_id
            where f.parent_object_id = @id
           union all
           select ck.name, 'check', c.name, null, null, 1
             from sys.check_constraints ck
             left join sys.columns c on c.object_id = ck.parent_object_id and c.column_id = ck.parent_column_id
            where ck.parent_object_id = @id
           order by 1, o`,
          id,
        );
        const keys = groupBy<(typeof keyRows)[number], KeyInfo>(
          keyRows,
          (r) => r.name,
          (r) => ({ name: r.name, kind: r.kind, columns: [], ...(r.refTable ? { refTable: r.refTable, refColumns: [] } : {}) }),
          (acc, r) => {
            if (r.col) acc.columns.push(r.col);
            if (r.refColumn) acc.refColumns?.push(r.refColumn);
          },
        );
        return { columns, indexes, keys };
      }),
  };
}

function formatType(type: string, len: number, precision: number, scale: number): string {
  if (['nvarchar', 'nchar'].includes(type)) return `${type}(${len === -1 ? 'max' : len / 2})`;
  if (['varchar', 'char', 'varbinary', 'binary'].includes(type)) return `${type}(${len === -1 ? 'max' : len})`;
  if (['decimal', 'numeric'].includes(type)) return `${type}(${precision},${scale})`;
  return type;
}
