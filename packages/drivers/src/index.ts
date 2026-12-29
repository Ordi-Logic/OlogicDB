import { mongodb } from './mongodb';
import { mssql } from './mssql';
import { mysqlAdapter } from './mysql';
import { oracle } from './oracle';
import { postgres } from './postgres';
import { sqlite } from './sqlite';
import type { Adapter, ConnectionConfig } from './types';

export * from './types';
export { inferColumns } from './mongodb';
export { cellValue } from './mongodb/ejson';
export { closeMongoClients } from './mongodb/client';
export { mongoToolsVersion } from './mongodb/backup';
export { rowKey } from './sql';
export { diffScript } from './diffSql';
export { sqlToolsVersion, type ToolEngine } from './sqlBackup';

const factories = { postgres, mysql: mysqlAdapter, mariadb: mysqlAdapter, mssql, oracle, sqlite, mongodb };

export function createAdapter(config: ConnectionConfig): Adapter {
  return factories[config.engine](config);
}
