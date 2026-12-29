import oracledb from 'oracledb';
import type { ConnectionConfig } from '../src';

export const ORACLE: ConnectionConfig = {
  engine: 'oracle', host: '127.0.0.1', port: 51521, username: 'system', password: 'Test_pass_123', database: 'FREEPDB1',
  file: '', tls: false, tlsVerify: true, srv: false, timeoutMs: 60_000,
};

/** Cite les noms donnés : sans cela Oracle les mettrait en majuscules. */
export const quoted = (sql: string, names: string[]) =>
  sql.replace(/'(?:[^']|'')*'|\b[a-z_]+\b/gi, (word) => (names.includes(word) ? `"${word}"` : word));

/** Recrée les schémas, puis exécute les instructions dans le premier. */
export async function oracleSchema(schemas: string[], statements: string[] = []) {
  const connection = await oracledb.getConnection({ user: 'system', password: ORACLE.password, connectString: '127.0.0.1:51521/FREEPDB1' });
  try {
    for (const name of schemas) {
      await connection.execute(`drop user "${name}" cascade`).catch((err: Error) => {
        if (!err.message.includes('ORA-01918')) throw err;
      });
      await connection.execute(`create user "${name}" no authentication`);
      await connection.execute(`grant unlimited tablespace to "${name}"`);
    }
    await connection.execute(`alter session set current_schema = "${schemas[0]}"`);
    await connection.execute("alter session set nls_timestamp_format = 'YYYY-MM-DD HH24:MI:SS.FF' nls_date_format = 'YYYY-MM-DD HH24:MI:SS'");
    for (const sql of statements) await connection.execute(sql, [], { autoCommit: true });
  } finally {
    await connection.close();
  }
}
