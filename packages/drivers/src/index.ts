import { mongodb } from './mongodb';
import { mssql } from './mssql';
import { mysqlAdapter } from './mysql';
import { postgres } from './postgres';
import { sqlite } from './sqlite';
import type { Adapter, ConnectionConfig } from './types';

export * from './types';
export { inferColumns } from './mongodb';
export { closeMongoClients } from './mongodb/client';
export { unsafeInteger } from './mongodb/ejson';
export { rowKey } from './sql';

const factories = { postgres, mysql: mysqlAdapter, mariadb: mysqlAdapter, mssql, sqlite, mongodb };

export function createAdapter(config: ConnectionConfig): Adapter {
  return factories[config.engine](config);
}
