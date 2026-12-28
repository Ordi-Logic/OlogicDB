import type { DbObject, Engine, ObjectDescription } from '@ologicdb/shared';

export interface ConnectionConfig {
  engine: Engine;
  host: string;
  port?: number;
  username: string;
  password: string;
  database: string;
  /** SQLite : chemin absolu déjà validé par l'appelant. */
  file: string;
  tls: boolean;
  tlsVerify: boolean;
  srv: boolean;
}

export interface ObjectRef {
  database: string;
  schema?: string;
  name: string;
}

export interface Adapter {
  /** Retourne la version du serveur. */
  test(): Promise<string>;
  listDatabases(): Promise<string[]>;
  listSchemas?(database: string): Promise<string[]>;
  listObjects(database: string, schema?: string): Promise<DbObject[]>;
  describe(ref: ObjectRef): Promise<ObjectDescription>;
}

export const TIMEOUT_MS = 10_000;

export class NotFoundError extends Error {}
