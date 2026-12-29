import { randomBytes } from 'node:crypto';
import oracledb from 'oracledb';
import { ORACLE_BACKUP_FILE } from '@ologicdb/shared';
import { quoting } from './adminSql';
import { DataError, type ServerBackupAccess } from './types';

type Open = <T>(fn: (connection: oracledb.Connection) => Promise<T>) => Promise<T>;

const quote = quoting.oracle;

function location(file: string): { dir: string; name: string } {
  const [, dir, name] = ORACLE_BACKUP_FILE.exec(file) ?? [];
  if (!dir || !name) throw new DataError('invalid_archive', file);
  return { dir: dir.toUpperCase(), name };
}

async function rows<R>(connection: oracledb.Connection, sql: string, binds: oracledb.BindParameters = {}): Promise<R[]> {
  return (await connection.execute<R>(sql, binds, { outFormat: oracledb.OUT_FORMAT_OBJECT })).rows ?? [];
}

/** Schéma cible : ceux qu'Oracle fournit contiennent les comptes et l'état du serveur. */
async function target(connection: oracledb.Connection, database: string): Promise<boolean> {
  const [user] = await rows<{ system: string }>(connection, 'select oracle_maintained as "system" from all_users where username = :name', {
    name: database,
  });
  if (user?.system === 'Y') throw new DataError('forbidden_statement', database);
  quote(database);
  if (database.includes("'")) throw new DataError('invalid_column', database);
  return !!user;
}

async function exists(connection: oracledb.Connection, dir: string, name: string): Promise<boolean> {
  const { outBinds } = await connection.execute<unknown>(
    `declare found boolean; len number; block number;
     begin utl_file.fgetattr(:dir, :name, found, len, block); :found := case when found then 1 else 0 end; end;`,
    { dir, name, found: { dir: oracledb.BIND_OUT, type: oracledb.NUMBER } },
  );
  return (outBinds as { found: number }).found === 1;
}

/** Fichier texte du serveur, lu en entier (journal ou script de Data Pump). */
async function read(connection: oracledb.Connection, dir: string, name: string): Promise<string> {
  const result = await connection.execute<{ text: string | null }>(
    `select to_clob(bfilename(:dir, :name), nls_charset_id('AL32UTF8')) as "text" from dual`,
    { dir, name },
    { outFormat: oracledb.OUT_FORMAT_OBJECT, fetchTypeHandler: () => ({ type: oracledb.STRING }) },
  );
  return result.rows?.[0]?.text ?? '';
}

const remove = (connection: oracledb.Connection, dir: string, name: string) =>
  connection.execute('begin utl_file.fremove(:dir, :name); end;', { dir, name }).catch(() => {});

interface Job {
  operation: 'EXPORT' | 'IMPORT' | 'SQL_FILE';
  dir: string;
  dump: string;
  log: string;
  /** Instructions PL/SQL propres au travail, avant son démarrage. */
  setup: string[];
  binds: Record<string, string>;
}

/** Lance un travail Data Pump et attend sa fin ; son journal dit ses erreurs. */
async function pump(connection: oracledb.Connection, { operation, dir, dump, log, setup, binds }: Job): Promise<void> {
  const mode = operation === 'SQL_FILE' ? 'FULL' : 'SCHEMA';
  const reuse = operation === 'EXPORT' ? ', reusefile => 0' : '';
  let failure: Error | undefined;
  let state = '';
  try {
    const { outBinds } = await connection.execute<unknown>(
      `declare
         h number;
         s varchar2(30);
       begin
         h := dbms_datapump.open('${operation}', '${mode}');
         begin
           dbms_datapump.add_file(h, :dump, :dir, filetype => dbms_datapump.ku$_file_type_dump_file${reuse});
           dbms_datapump.add_file(h, :log, :dir, filetype => dbms_datapump.ku$_file_type_log_file);
           ${setup.join('\n')}
           dbms_datapump.start_job(h);
           dbms_datapump.wait_for_job(h, s);
         exception when others then
           begin dbms_datapump.stop_job(h, 1, 0); exception when others then null; end;
           raise;
         end;
         :state := s;
       end;`,
      { ...binds, dir, dump, log, state: { dir: oracledb.BIND_OUT, type: oracledb.STRING, maxSize: 30 } },
    );
    state = (outBinds as { state: string }).state;
  } catch (err) {
    failure = err as Error;
  }
  const journal = await read(connection, dir, log).catch(() => '');
  const errors = journal.split('\n').filter((l) => /\b(ORA|UDI|UDE)-\d{5}/.test(l));
  if (failure || state !== 'COMPLETED' || errors.length) {
    throw new DataError('tool_failed', [failure?.message, ...errors].filter(Boolean).slice(0, 20).join('\n') || state);
  }
}

/** Schéma contenu dans un fichier, d'après les instructions que Data Pump en tirerait ; rien n'est exécuté. */
async function sourceSchema(connection: oracledb.Connection, dir: string, dump: string, log: string): Promise<string> {
  const script = `${log}.sql`;
  try {
    await pump(connection, {
      operation: 'SQL_FILE',
      dir,
      dump,
      log,
      setup: ['dbms_datapump.add_file(h, :script, :dir, filetype => dbms_datapump.ku$_file_type_sql_file);'],
      binds: { script },
    });
    const text = await read(connection, dir, script);
    const owner =
      /^\s*CREATE USER "([^"]+)"/m.exec(text)?.[1] ??
      /^\s*(?:CREATE|ALTER)\b[^"\n]*?"([^"]+)"\."/m.exec(text)?.[1];
    if (!owner) throw new DataError('invalid_archive');
    return owner;
  } finally {
    await remove(connection, dir, script);
  }
}

/** Ordre de suppression : ce qui dépend des autres d'abord. */
const DROPS = ['MATERIALIZED VIEW', 'VIEW', 'TABLE', 'SEQUENCE', 'SYNONYM', 'PACKAGE', 'PROCEDURE', 'FUNCTION', 'TYPE'];

const contents = (connection: oracledb.Connection, owner: string) =>
  rows<{ n: string; t: string }>(
    connection,
    `select object_name as "n", object_type as "t" from all_objects
      where owner = :owner and object_type in (${DROPS.map((t) => `'${t}'`).join(', ')}) and secondary = 'N'
        and object_name not like 'BIN$%' and object_name not like 'ISEQ$$%' and object_name not like 'SYS\\_%' escape '\\'
      order by 1`,
    { owner },
  );

/** Vide le schéma ; le compte, son mot de passe et ses droits restent. */
async function empty(connection: oracledb.Connection, owner: string) {
  const found = await contents(connection, owner);
  for (const type of DROPS) {
    for (const { n } of found.filter((o) => o.t === type)) {
      const tail = type === 'TABLE' ? ' cascade constraints purge' : type === 'TYPE' ? ' force' : '';
      await connection.execute(`drop ${type.toLowerCase()} ${quote(owner)}.${quote(n)}${tail}`).catch((err: Error) => {
        // Déjà parti avec un autre : table d'une vue matérialisée, par exemple.
        if (!/ORA-(00942|02289|01434|04043|12003)/.test(err.message)) throw err;
      });
    }
  }
}

/** Data Pump : le fichier est dans un `DIRECTORY` du serveur Oracle. */
export function oracleBackup(open: Open): ServerBackupAccess {
  const journalName = () => `ologicdb-${randomBytes(6).toString('hex')}.log`;
  return {
    backup: (database, file) =>
      open(async (connection) => {
        const { dir, name } = location(file);
        if (!(await target(connection, database))) throw new DataError('row_not_found', database);
        if (await exists(connection, dir, name)) throw new DataError('backup_exists', file);
        await pump(connection, {
          operation: 'EXPORT',
          dir,
          dump: name,
          log: `${name}.log`,
          setup: [`dbms_datapump.metadata_filter(h, 'SCHEMA_EXPR', 'IN (''' || :owner || ''')');`],
          binds: { owner: database },
        });
      }),

    restore: (database, file, { replace }) =>
      open(async (connection) => {
        const { dir, name } = location(file);
        const present = await target(connection, database);
        if (present && !replace && (await contents(connection, database)).length) throw new DataError('restore_conflict', database);
        const log = journalName();
        try {
          // La lecture préalable vérifie aussi le fichier, avant toute suppression.
          const origin = await sourceSchema(connection, dir, name, log);
          if (present && replace) await empty(connection, database);
          const setup: string[] = [];
          const binds: Record<string, string> = {};
          if (origin !== database) {
            setup.push(`dbms_datapump.metadata_remap(h, 'REMAP_SCHEMA', :origin, :owner);`);
            Object.assign(binds, { origin, owner: database });
          }
          // Un compte existant garde son mot de passe et ses droits.
          if (present) setup.push(`dbms_datapump.metadata_filter(h, 'EXCLUDE_PATH_EXPR', 'IN (''USER'', ''SYSTEM_GRANT'', ''ROLE_GRANT'', ''DEFAULT_ROLE'')');`);
          await pump(connection, { operation: 'IMPORT', dir, dump: name, log, setup, binds });
        } finally {
          await remove(connection, dir, log);
        }
      }),
  };
}
