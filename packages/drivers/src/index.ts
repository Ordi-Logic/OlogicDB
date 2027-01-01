import { mongodb } from './mongodb';
import { mssql } from './mssql';
import { mysqlAdapter } from './mysql';
import { oracle } from './oracle';
import { drainServer } from './pool';
import { postgres } from './postgres';
import { sqlite } from './sqlite';
import type { Adapter, ConnectionConfig } from './types';

export * from './types';
export { inferColumns } from './mongodb';
export { cellValue } from './mongodb/ejson';
export { closeMongoClients } from './mongodb/client';
export { closeSqlPools } from './pool';
export { mongoToolsVersion } from './mongodb/backup';
export { rowKey } from './sql';
export { diffScript } from './diffSql';
export { sqlToolsVersion, type ToolEngine } from './sqlBackup';

const factories = { postgres, mysql: mysqlAdapter, mariadb: mysqlAdapter, mssql, oracle, sqlite, mongodb };

/** Instruction saisie qu'une connexion en attente ferait échouer. */
const DROPS = /\b(drop|alter|rename)\s+(database|schema|user)\b/i;

export function createAdapter(config: ConnectionConfig): Adapter {
  const adapter = factories[config.engine](config);
  if (config.engine === 'sqlite' || config.engine === 'mongodb') return adapter;

  const drained = <A extends unknown[], R>(fn: (...args: A) => Promise<R>) => async (...args: A) => {
    await drainServer(config);
    return fn(...args);
  };
  const { planAdmin, runQuery, backup, serverBackup } = adapter;
  return {
    ...adapter,
    planAdmin: async (database, op, rights) => {
      const plan = await planAdmin(database, op, rights);
      return { ...plan, execute: drained(plan.execute) };
    },
    runQuery: async (database, text, options) => {
      if (DROPS.test(text)) await drainServer(config);
      return runQuery(database, text, options);
    },
    ...(backup ? { backup: { ...backup, restore: drained(backup.restore) } } : {}),
    ...(serverBackup ? { serverBackup: { ...serverBackup, restore: drained(serverBackup.restore) } } : {}),
  };
}
