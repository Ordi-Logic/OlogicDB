import type { AdminOp, BuilderSpec, DbObject, DbUser, MongoCollectionList, MongoCollectionStats, MongoDatabaseInfo, MongoField, MongoFindResult, MongoAggregateResult, MongoIndex, MongoInfo, MongoSort, Scalar, Engine, Filter, ObjectDescription, Sort, TableColumns, Values } from '@ologicdb/shared';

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
  /** MongoDB : URI brute, à la place de l'hôte et du port. */
  uri?: string;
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
  /** MongoDB : le changement de `_id` est confirmé, le document est recréé. */
  changeId?: boolean;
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
  /** MongoDB : droits à vérifier sur la requête ; absents, les plus restreints. */
  rights?: DocumentUser;
}

export interface QueryAccess {
  /** Exécute le texte saisi par l'utilisateur, avec les droits du compte de la connexion. */
  runQuery(database: string, text: string, options: RunOptions): Promise<RawSet[]>;
  /** Requête du constructeur visuel ; `text` est sa forme lisible. */
  build(database: string, spec: BuilderSpec, options: RunOptions): Promise<{ text: string; set: RawSet }>;
  /**
   * Tables et colonnes d'une base, pour l'autocomplétion, le constructeur et l'assistant.
   * MongoDB ne donne que les collections, sauf avec `sampleFields` : les champs sont alors
   * déduits d'un échantillon de documents (50 collections au plus).
   */
  listColumns(database: string, options?: { sampleFields?: boolean }): Promise<TableColumns[]>;
}

/** Opération d'administration préparée : ce qui sera exécuté, puis son exécution. */
export interface AdminPlan {
  /** Instructions lisibles, mots de passe masqués. */
  statements: string[];
  execute(): Promise<void>;
}

export interface AdminAccess {
  planAdmin(database: string, op: AdminOp, rights?: DocumentUser): Promise<AdminPlan>;
  /** Comptes du serveur (MongoDB : de la base d'authentification). */
  listUsers(database: string): Promise<DbUser[]>;
  /** Retourne le nombre de lignes insérées. En SQL, tout est annulé à la première erreur. */
  importRows(ref: ObjectRef, rows: ImportRow[]): Promise<number>;
}
/** SQL : valeurs par colonne. MongoDB : valeurs à interpréter, ou document en Extended JSON. */
export type ImportRow = Record<string, Scalar> | { document: string };

/** Moteurs à documents : ce que le modèle tables et colonnes ne couvre pas. */
export interface DocumentAccess {
  /** Collections et vues d'une base, avec de quoi construire l'arbre. */
  collections(database: string): Promise<MongoCollectionList>;
  databases(): Promise<MongoDatabaseInfo[]>;
  /** `truncated` : au-delà de la limite, les collections restantes sont sans statistiques. */
  stats(database: string): Promise<{ collections: MongoCollectionStats[]; truncated: boolean }>;
  info(ref: ObjectRef): Promise<MongoInfo>;
  /** Champs d'un échantillon de documents. */
  fields(ref: ObjectRef): Promise<MongoField[]>;
  find(ref: ObjectRef, query: DocumentQuery, user: DocumentUser): Promise<MongoFindResult>;
  countMatching(ref: ObjectRef, filter: string, user: DocumentUser): Promise<number>;
  /** Tous les documents filtrés, dans la limite de `max`, pour l'export. */
  page(ref: ObjectRef, query: Pick<DocumentQuery, 'filter' | 'sort'>, max: number, user: DocumentUser): Promise<RawPage>;
  indexes(ref: ObjectRef): Promise<MongoIndex[]>;
  /** `$set` ou `$unset` d'un champ sur des documents désignés par leur clé ; retourne le nombre trouvé. */
  modify(ref: ObjectRef, keys: Values[], change: { set?: { path: string; value: string }; unset?: string }): Promise<number>;
  removeMany(ref: ObjectRef, keys: Values[]): Promise<number>;
  aggregate(ref: ObjectRef, pipeline: string, options: { limit: number; signal?: AbortSignal }, user: DocumentUser): Promise<Omit<MongoAggregateResult, 'durationMs'>>;
}

/** Ce que les garde-fous doivent savoir de l'utilisateur. */
export interface DocumentUser {
  /** $where, $function et $accumulator exécutent du code sur le serveur. */
  admin: boolean;
  /** $out et $merge écrivent. */
  write: boolean;
}
export interface DocumentQuery {
  /** Extended JSON ; vide : tous les documents. */
  filter: string;
  sort: MongoSort[];
  limit: number;
  offset: number;
  after?: string;
}

export interface Adapter extends DataAccess, QueryAccess, AdminAccess {
  documents?: DocumentAccess;
  /** Retourne la version du serveur. */
  test(): Promise<string>;
  listDatabases(): Promise<string[]>;
  listSchemas?(database: string): Promise<string[]>;
  listObjects(database: string, schema?: string): Promise<DbObject[]>;
  describe(ref: ObjectRef): Promise<ObjectDescription>;
}

export const TIMEOUT_MS = 10_000;

export class NotFoundError extends Error {}

export type DataErrorCode = 'row_not_found' | 'conflict' | 'not_editable' | 'invalid_column' | 'invalid_document' | 'invalid_query' | 'forbidden_statement' | 'cancelled' | 'unsupported_operation' | 'invalid_import';
export class DataError extends Error {
  constructor(public code: DataErrorCode, public detail?: string) {
    super(code);
  }
}
