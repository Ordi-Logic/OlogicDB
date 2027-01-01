import type { Readable } from 'node:stream';
import type { AdminOp, MongoAccount, MongoAccountOp, MongoTrash, MongoRestoreReport, MongoOperation, MongoRole, MongoServerStatus, MongoFile, MongoSchema, MongoValueCount, BulkChange, MongoAffected, MongoExplain, MongoImportReport, BuilderSpec, DbObject, DbUser, MongoCollectionList, MongoCollectionStats, MongoDatabaseInfo, SqlDatabaseInfo, SqlServerInfo, SqlSession, SqlTableStats, MongoField, MongoFindResult, MongoAggregateResult, MongoIndex, MongoInfo, MongoSort, Scalar, Engine, Filter, DatabaseSchema, ObjectDescription, SqlPlan, Sort, TableColumns, Values } from '@ologicdb/shared';

/** Lignes demandées à la fois à un curseur. */
export const BATCH = 1000;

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
  /**
   * Lecture par curseur, pour un export sans tout garder en mémoire. Absente là où le moteur
   * ne l'offre pas : l'appelant lit alors avec `browse`.
   */
  export?(ref: ObjectRef, query: Omit<BrowseQuery, 'offset'>): Promise<RawExport>;
}

export interface RawExport {
  columns: string[];
  /** Il reste des lignes au-delà de `limit` ; connu avant de lire. */
  truncated: boolean;
  /** Par paquets. Arrêter de l'itérer ferme la connexion. */
  rows: AsyncIterable<RawValue[][]>;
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
  /** Types et taux de présence des champs d'un échantillon. */
  schema(ref: ObjectRef): Promise<MongoSchema>;
  /** Valeurs les plus fréquentes d'un champ. */
  values(ref: ObjectRef, field: string): Promise<MongoValueCount[]>;
  find(ref: ObjectRef, query: DocumentQuery, user: DocumentUser): Promise<MongoFindResult>;
  countMatching(ref: ObjectRef, filter: string, user: DocumentUser): Promise<number>;
  /** Tous les documents filtrés, dans la limite de `max`, pour l'export. */
  page(ref: ObjectRef, query: Pick<DocumentQuery, 'filter' | 'sort'>, max: number, user: DocumentUser): Promise<RawPage>;
  indexes(ref: ObjectRef): Promise<MongoIndex[]>;
  serverStatus(): Promise<MongoServerStatus>;
  operations(): Promise<MongoOperation[]>;
  killOperation(id: string): Promise<void>;
  accounts(): Promise<MongoAccount[]>;
  /** Rôles d'une base, ceux du serveur compris. */
  roles(database: string): Promise<MongoRole[]>;
  manageAccount(op: MongoAccountOp): Promise<void>;
  /** GridFS : pour ces méthodes, `ref.name` est le nom du bucket. */
  files(ref: ObjectRef, query: { search: string; sort: string; dir: 'asc' | 'desc'; offset: number; limit: number }): Promise<{ files: MongoFile[]; total: number }>;
  upload(ref: ObjectRef, filename: string, source: Readable): Promise<void>;
  download(ref: ObjectRef, key: Values): Promise<{ filename: string; length: number; stream: Readable }>;
  updateFile(ref: ObjectRef, key: Values, change: { filename?: string; metadata?: string }): Promise<void>;
  removeFiles(ref: ObjectRef, keys: Values[]): Promise<number>;
  /** Morceaux sans fichier, anciens d'au moins une heure. */
  orphans(ref: ObjectRef, remove: boolean): Promise<{ count: number }>;
  /** Compacte la collection ; retourne les octets rendus. */
  compact(ref: ObjectRef): Promise<{ freed: number }>;
  /** `$set` ou `$unset` d'un champ sur des documents désignés par leur clé ; retourne le nombre trouvé. */
  modify(ref: ObjectRef, keys: Values[], change: { set?: { path: string; value: string }; unset?: string }): Promise<number>;
  removeMany(ref: ObjectRef, keys: Values[]): Promise<number>;
  /** Corbeille d'une collection : réglage et documents supprimés, du plus récent au plus ancien. */
  trash(ref: ObjectRef, page: { offset: number; limit: number }): Promise<MongoTrash>;
  /** Rétention en jours (0 : illimitée) ; null désactive sans vider. */
  configureTrash(ref: ObjectRef, days: number | null): Promise<void>;
  /** Un document dont l'`_id` est repris n'est pas restauré. */
  restoreTrash(ref: ObjectRef, keys: Values[]): Promise<{ restored: number; skipped: number }>;
  /** Sans `keys` : toute la corbeille. */
  purgeTrash(ref: ObjectRef, keys?: Values[]): Promise<number>;
  /** Archive `mongodump` d'une base. `tools` : dossier des outils, sinon ceux du PATH. */
  dump(database: string, options: { gzip: boolean; tools?: string }): Promise<Readable>;
  /** Sans `replace`, refusée si une collection de l'archive existe déjà. */
  restore(database: string, file: string, options: { replace: boolean; tools?: string }): Promise<MongoRestoreReport>;
  /** Tous les documents filtrés, un par un, en Extended JSON compact. */
  stream(ref: ObjectRef, query: Pick<DocumentQuery, 'filter' | 'sort'>, user: DocumentUser): AsyncGenerator<string>;
  /** Ce qu'une opération en lot toucherait. */
  affected(ref: ObjectRef, selection: Selection, change: BulkChange | undefined, user: DocumentUser): Promise<MongoAffected>;
  /** Modifie, ou supprime sans `change`, par lots ; retourne le nombre de documents traités. */
  batch(ref: ObjectRef, selection: Selection, change: BulkChange | undefined, user: DocumentUser, options: { signal: AbortSignal; progress: (done: number) => void }): Promise<number>;
  load(ref: ObjectRef, rows: ImportRow[], options: { stopOnError: boolean }): Promise<MongoImportReport>;
  explain(ref: ObjectRef, query: Pick<DocumentQuery, 'filter' | 'sort'>, user: DocumentUser): Promise<MongoExplain>;
  aggregate(ref: ObjectRef, pipeline: string, options: { limit: number; signal?: AbortSignal; preview?: boolean }, user: DocumentUser): Promise<Omit<MongoAggregateResult, 'durationMs'>>;
}

/** `keys` désigne des documents un par un ; sinon `filter` (vide : tous). */
export interface Selection {
  filter?: string;
  keys?: Values[];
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

/** Serveur SQL dans son ensemble ; SQLite n'en a pas. */
export interface ServerAccess {
  databases(): Promise<SqlDatabaseInfo[]>;
  info(): Promise<SqlServerInfo>;
  /** Requêtes en cours, hors celle de cette lecture. */
  sessions(): Promise<SqlSession[]>;
  /** Interrompt la requête ; SQL Server ne sait que fermer la session. */
  kill(id: string): Promise<void>;
}
/** Au-delà, les bases restantes d'un serveur sont listées sans nombre de tables. */
export const TABLE_COUNT_MAX = 50;

/** Sauvegarde et restauration d'une base SQL sous forme de fichier. */
export interface BackupAccess {
  /** Extension du fichier produit. */
  extension: 'dump' | 'sql' | 'db';
  /** `tools` : dossier des outils, sinon ceux du PATH ; `dir` : où écrire un fichier temporaire. */
  dump(database: string, options: { tools?: string; dir: string }): Promise<Readable>;
  restore(database: string, file: string, options: { replace: boolean; tools?: string }): Promise<void>;
}

/** SQL Server ne sauvegarde que sur ses propres disques. */
export interface ServerBackupAccess {
  backup(database: string, file: string): Promise<void>;
  restore(database: string, file: string, options: { replace: boolean }): Promise<void>;
}

export interface Adapter extends DataAccess, QueryAccess, AdminAccess {
  documents?: DocumentAccess;
  backup?: BackupAccess;
  serverBackup?: ServerBackupAccess;
  server?: ServerAccess;
  /** Tables et vues d'une base SQL, avec leurs tailles. */
  tableStats?(database: string): Promise<SqlTableStats[]>;
  /** Structure de toutes les tables d'une base SQL. */
  schema?(database: string): Promise<DatabaseSchema>;
  /** Plan estimé d'une instruction SQL, qui n'est pas exécutée. */
  explain?(database: string, text: string, signal?: AbortSignal): Promise<SqlPlan>;
  /** Retourne la version du serveur. */
  test(): Promise<string>;
  listDatabases(): Promise<string[]>;
  listSchemas?(database: string): Promise<string[]>;
  listObjects(database: string, schema?: string): Promise<DbObject[]>;
  describe(ref: ObjectRef): Promise<ObjectDescription>;
}

export const TIMEOUT_MS = 10_000;

export class NotFoundError extends Error {}

export type DataErrorCode = 'row_not_found' | 'conflict' | 'not_editable' | 'invalid_column' | 'invalid_document' | 'invalid_query' | 'forbidden_statement' | 'cancelled' | 'unsupported_operation' | 'invalid_import' | 'not_explainable' | 'restore_conflict' | 'backup_exists' | 'invalid_archive' | 'tool_failed';
export class DataError extends Error {
  constructor(public code: DataErrorCode, public detail?: string) {
    super(code);
  }
}
