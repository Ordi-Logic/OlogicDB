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
export const AGGREGATE_LIMITS = [100, 1000, 10_000] as const;
/** Étapes qui écrivent : interdites en lecture seule, et signalées avant exécution. */
export const WRITE_STAGES = ['$out', '$merge'];
export const MAX_SELECTION = 500;
