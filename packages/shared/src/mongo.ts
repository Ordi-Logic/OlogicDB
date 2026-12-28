/** Types échangés par les écrans MongoDB. Les documents voyagent en Extended JSON sans perte. */
export interface MongoSort {
  field: string;
  dir: 'asc' | 'desc';
}
export const MONGO_PAGE_SIZES = [20, 50, 100, 500] as const;

export interface MongoFindResult {
  documents: string[];
  /** Identifiant de chaque document, à renvoyer pour le modifier ; null s'il ne peut pas l'être. */
  keys: ({ _id: string } | null)[];
  hasMore: boolean;
  /** Position à renvoyer pour lire la page suivante sans la recompter depuis le début. */
  next?: string;
}
export interface MongoField {
  path: string;
  /** Types BSON rencontrés ; pour un tableau, aussi ceux de ses éléments. */
  types: string[];
}
export interface MongoDatabaseInfo {
  name: string;
  size: number;
  /** null : le compte ne peut pas les lister. */
  collections: number | null;
  system: boolean;
}
export interface MongoStats {
  count: number | null;
  size: number;
  avgSize: number;
  storageSize: number;
  indexes: number;
  indexSize: number;
}
export interface MongoCollectionStats {
  name: string;
  type: string;
  /** null : vue, ou statistiques refusées à ce compte. */
  stats: MongoStats | null;
}
export interface MongoInfo {
  type: string;
  capped: boolean;
  /** Options de création, en Extended JSON. */
  options: string;
  viewOn?: string;
  pipeline?: string;
  stats: MongoStats | null;
}
export const SYSTEM_DATABASES = ['admin', 'local', 'config'];
/** Collections dont les statistiques sont lues, au plus. */
export const MONGO_STATS_MAX = 300;

export interface MongoIndex {
  name: string;
  /** Champ et sens : 1, -1, `text`, `2dsphere`, `hashed`… */
  keys: [string, number | string][];
  unique: boolean;
  sparse: boolean;
  /** Durée de vie des documents, en secondes. */
  ttl?: number;
  /** Autres options, en Extended JSON ; vide s'il n'y en a pas. */
  options: string;
}
export interface MongoAggregateResult {
  documents: string[];
  truncated: boolean;
  durationMs: number;
}
export const PREVIEW_ROWS = 20;
export const AGGREGATE_LIMITS = [100, 1000, 10_000] as const;
/** Étapes qui écrivent : interdites en lecture seule, et signalées avant exécution. */
export const WRITE_STAGES = ['$out', '$merge'];
export const MAX_SELECTION = 500;

export const BULK_OPS = ['set', 'default', 'unset', 'rename', 'copy', 'convert', 'inc', 'now', 'lower', 'upper', 'trim', 'push', 'pull'] as const;
export type BulkOp = (typeof BULK_OPS)[number];
export const CONVERT_TYPES = ['string', 'int', 'long', 'double', 'decimal', 'bool', 'date', 'objectId'] as const;
export interface BulkChange {
  op: BulkOp;
  field: string;
  /** `rename` et `copy` : champ d'arrivée. */
  to?: string;
  /** `set`, `default`, `inc`, `push`, `pull` : valeur en Extended JSON. */
  value?: string;
  /** `convert` : type d'arrivée. */
  type?: (typeof CONVERT_TYPES)[number];
}
/** Opérations sur les documents d'un filtre, lancées en tâche de fond ; sans `change`, ils sont supprimés. */
export const BULK_BATCH = 5000;
export interface MongoAffected {
  count: number;
  samples: string[];
}
export interface MongoJob {
  id: string;
  state: 'running' | 'done' | 'cancelled' | 'failed';
  done: number;
  total: number;
  error?: string;
}
export const IMPORT_ERRORS_MAX = 100;
export interface MongoImportReport {
  inserted: number;
  failed: number;
  /** Les premières erreurs ; `line` est le rang du document dans le fichier. */
  errors: { line: number; message: string }[];
}
export interface MongoImportPreview {
  format: 'json' | 'ndjson' | 'csv';
  count: number;
  samples: string[];
  fields: MongoField[];
}
export interface MongoExplain {
  /** Étapes du plan retenu, de la racine aux feuilles. */
  stages: string[];
  indexes: string[];
  collectionScan: boolean;
  sortInMemory: boolean;
  returned: number;
  docsExamined: number;
  keysExamined: number;
  millis: number;
  /** Index proposé selon la règle égalité, tri, plage ; null s'il n'y a rien à gagner. */
  suggestion: [string, 1 | -1][] | null;
  plan: string;
}

export const SCHEMA_SAMPLE = 1000;
export interface MongoSchema {
  sampled: number;
  /** `types` : nom BSON et nombre d'occurrences, du plus fréquent au plus rare. */
  fields: { path: string; present: number; types: [string, number][] }[];
}
export interface MongoValueCount {
  /** Valeur en Extended JSON. */
  value: string;
  count: number;
}
export const VALUES_MAX = 50;
export const VALIDATION_LEVELS = ['strict', 'moderate', 'off'] as const;
export const VALIDATION_ACTIONS = ['error', 'warn'] as const;
export const GRANULARITIES = ['seconds', 'minutes', 'hours'] as const;
/** Options de création d'une collection MongoDB. `validator` est en Extended JSON. */
export interface CollectionOptions {
  capped?: { size: number; max?: number };
  timeseries?: { timeField: string; metaField?: string; granularity?: (typeof GRANULARITIES)[number]; expireAfterSeconds?: number };
  validator?: string;
  /** Crée un bucket GridFS (`.files` et `.chunks`). */
  gridfs?: boolean;
}

export interface MongoFile {
  key: { _id: string };
  /** `_id` en Extended JSON. */
  id: string;
  filename: string;
  length: number;
  chunkSize: number;
  uploadDate: string;
  /** Extended JSON ; vide s'il n'y en a pas. */
  metadata: string;
}
export const FILE_SORTS = ['filename', 'length', 'uploadDate'] as const;
export const PREVIEW_MAX_BYTES = 2 * 1024 * 1024;
/** Types affichables sans risque, d'après l'extension : jamais de HTML ni de SVG interprétés. */
const PREVIEW_TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', avif: 'image/avif',
  pdf: 'application/pdf', mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', m4a: 'audio/mp4', mp4: 'video/mp4', webm: 'video/webm',
  ...Object.fromEntries(['txt', 'md', 'csv', 'json', 'xml', 'yml', 'yaml', 'log', 'html', 'htm', 'svg', 'css', 'js', 'ts', 'sql'].map((e) => [e, 'text/plain'])),
};
/** null : pas d'aperçu. */
export const previewType = (filename: string): string | null => PREVIEW_TYPES[/\.([a-z0-9]+)$/i.exec(filename)?.[1]?.toLowerCase() ?? ''] ?? null;

export interface MongoServerStatus {
  version: string;
  host: string;
  /** `standalone`, `replicaSet` ou `sharded`. */
  topology: string;
  setName?: string;
  uptime: number;
  connections: { current: number; available: number };
  /** Compteurs cumulés depuis le démarrage. */
  operations: Record<string, number>;
  network: { bytesIn: number; bytesOut: number };
  /** En octets ; null quand le serveur ne le dit pas. */
  memory: number | null;
  cache: { used: number; max: number } | null;
}
export interface MongoOperation {
  id: string;
  op: string;
  namespace: string;
  seconds: number;
  client: string;
  /** Extended JSON, abrégé. */
  command: string;
}
export interface MongoRoleRef {
  role: string;
  db: string;
}
export interface MongoAccount {
  user: string;
  db: string;
  roles: MongoRoleRef[];
}
export interface MongoRole {
  role: string;
  db: string;
  builtin: boolean;
  roles: MongoRoleRef[];
  /** Extended JSON. */
  privileges: string;
}
export type MongoAccountOp =
  | { kind: 'createUser'; db: string; user: string; password: string; roles: MongoRoleRef[] }
  | { kind: 'updateUser'; db: string; user: string; password?: string; roles?: MongoRoleRef[] }
  | { kind: 'dropUser'; db: string; user: string }
  /** `privileges` : tableau en Extended JSON. */
  | { kind: 'createRole' | 'updateRole'; db: string; role: string; roles: MongoRoleRef[]; privileges: string }
  | { kind: 'dropRole'; db: string; role: string };

export const TRASH_DAYS_MAX = 20_000;
export interface MongoTrash {
  /** Faux : vue, série temporelle, GridFS ou collection système. */
  eligible: boolean;
  /** Rétention en jours (0 : illimitée) ; null : corbeille désactivée. */
  days: number | null;
  total: number;
  /** `document` : Extended JSON ; `key` désigne l'entrée de la corbeille. */
  entries: { key: { _id: string }; deletedAt: string; document: string }[];
}

export interface MongoRestoreReport {
  collections: number;
  /** Documents restaurés, et ceux que le serveur a refusés. */
  restored: number;
  failed: number;
}
