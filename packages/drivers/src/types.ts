import type { BuilderSpec, DbObject, Engine, Filter, ObjectDescription, Sort, TableColumns, Values } from '@ologicdb/shared';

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
  timeoutMs?: number;
  /** SQLite : ouvrir le fichier en lecture seule. Les autres moteurs s'appuient sur le compte utilisé. */
  readOnly?: boolean;
}

export interface ObjectRef {
  database: string;
  schema?: string;
  name: string;
}

export interface BrowseQuery {
  filters: Filter[];
  sort: Sort[];
  limit: number;
  offset: number;
}
export type RawValue = string | number | boolean | null | Buffer;
export interface RawPage {
  columns: { name: string; type: string; readOnly: boolean }[];
  rows: RawValue[][];
  rowKeys: (Values | null)[];
  hasMore: boolean;
  documents?: string[];
}
/** SQL : `values`. MongoDB : `document` en Extended JSON. */
export interface RowInput {
  values?: Values;
  document?: string;
}
export interface RowUpdate extends RowInput {
  key: Values;
  /** MongoDB : document tel que lu, pour détecter une modification concurrente. */
  original?: string;
}

export interface DataAccess {
  browse(ref: ObjectRef, query: BrowseQuery): Promise<RawPage>;
  count(ref: ObjectRef, filters: Filter[]): Promise<number>;
  insert(ref: ObjectRef, input: RowInput): Promise<void>;
  update(ref: ObjectRef, input: RowUpdate): Promise<void>;
  remove(ref: ObjectRef, key: Values): Promise<void>;
}

export interface RawSet {
  columns: string[];
  rows: RawValue[][];
  truncated: boolean;
  affected?: number;
}
export interface RunOptions {
  maxRows: number;
  signal?: AbortSignal;
}

export interface QueryAccess {
  /** Exécute le texte saisi par l'utilisateur, avec les droits du compte de la connexion. */
  runQuery(database: string, text: string, options: RunOptions): Promise<RawSet[]>;
  /** Requête du constructeur visuel ; `text` est sa forme lisible. */
  build(database: string, spec: BuilderSpec, options: RunOptions): Promise<{ text: string; set: RawSet }>;
  /** Tables et colonnes d'une base, pour l'autocomplétion et le constructeur. */
  listColumns(database: string): Promise<TableColumns[]>;
}

export interface Adapter extends DataAccess, QueryAccess {
  /** Retourne la version du serveur. */
  test(): Promise<string>;
  listDatabases(): Promise<string[]>;
  listSchemas?(database: string): Promise<string[]>;
  listObjects(database: string, schema?: string): Promise<DbObject[]>;
  describe(ref: ObjectRef): Promise<ObjectDescription>;
}

export const TIMEOUT_MS = 10_000;

export class NotFoundError extends Error {}

export type DataErrorCode = 'row_not_found' | 'conflict' | 'not_editable' | 'invalid_column' | 'invalid_document' | 'invalid_query' | 'forbidden_statement' | 'cancelled';
export class DataError extends Error {
  constructor(public code: DataErrorCode, public detail?: string) {
    super(code);
  }
}
