// Sans dépendance : importé par le navigateur, où zod n'a pas sa place (CSP sans eval).
export const ENGINES = ['postgres', 'mysql', 'mariadb', 'mssql', 'sqlite', 'mongodb'] as const;
export type Engine = (typeof ENGINES)[number];
export const DEFAULT_PORTS: Record<Engine, number | undefined> = {
  postgres: 5432, mysql: 3306, mariadb: 3306, mssql: 1433, mongodb: 27017, sqlite: undefined,
};
export const ROLES = ['admin', 'editor', 'reader'] as const;
export type Role = (typeof ROLES)[number];
export const LANGUAGES = ['fr', 'en'] as const;
export type Language = (typeof LANGUAGES)[number];
export const THEMES = ['system', 'light', 'dark'] as const;
export type Theme = (typeof THEMES)[number];
export interface User {
  id: string;
  username: string;
  role: Role;
  source: 'local' | 'ldap' | 'oidc';
  disabled: boolean;
  language: Language;
  theme: Theme;
}
/** Vue réduite pour les utilisateurs non administrateurs. */
export interface ConnectionSummary {
  id: string;
  name: string;
  engine: Engine;
  /** L'utilisateur courant peut saisir des requêtes. */
  canQuery: boolean;
}
export interface Capabilities {
  schemas: boolean;
  documents: boolean;
}
export const CAPABILITIES: Record<Engine, Capabilities> = {
  postgres: { schemas: true, documents: false },
  mssql: { schemas: true, documents: false },
  mysql: { schemas: false, documents: false },
  mariadb: { schemas: false, documents: false },
  sqlite: { schemas: false, documents: false },
  mongodb: { schemas: false, documents: true },
};
export type ObjectKind = 'table' | 'view' | 'collection';
export interface DbObject {
  name: string;
  kind: ObjectKind;
}
export interface ColumnInfo {
  name: string;
  type: string;
  nullable: boolean;
  default: string | null;
  primaryKey: boolean;
}
export interface IndexInfo {
  name: string;
  columns: string[];
  unique: boolean;
  primary: boolean;
}
export interface KeyInfo {
  name: string;
  kind: 'primary' | 'foreign' | 'unique' | 'check';
  columns: string[];
  refTable?: string;
  refColumns?: string[];
}
export interface ObjectDescription {
  columns: ColumnInfo[];
  indexes: IndexInfo[];
  keys: KeyInfo[];
  /** Colonnes déduites d'un échantillon de documents (MongoDB). */
  sampled?: number;
}

export const FILTER_OPS = ['eq', 'neq', 'lt', 'lte', 'gt', 'gte', 'contains', 'startsWith', 'isNull', 'notNull'] as const;
export type FilterOp = (typeof FILTER_OPS)[number];
export interface Filter {
  column: string;
  op: FilterOp;
  value?: string;
}
export interface Sort {
  column: string;
  dir: 'asc' | 'desc';
}
export const PAGE_SIZES = [50, 100, 500] as const;
export const EXPORT_MAX_ROWS = 100_000;

export type Scalar = string | number | boolean | null;
export type Values = Record<string, Scalar>;
/** Valeur non modifiable dans la grille : binaire (taille en octets) ou texte trop long (aperçu). */
export type Cell = Scalar | { binary: number } | { truncated: string };

export interface DataPage {
  columns: { name: string; type: string; readOnly: boolean }[];
  rows: Cell[][];
  /** Identifiant de chaque ligne, à renvoyer tel quel pour la modifier ; null si elle ne peut pas l'être. */
  rowKeys: (Values | null)[];
  hasMore: boolean;
  /** MongoDB : documents en Extended JSON, null si trop volumineux pour être modifiés. */
  documents?: (string | null)[];
}

export const QUERY_LIMITS = [100, 1000, 10_000] as const;

export interface ResultSet {
  columns: string[];
  rows: Cell[][];
  /** La limite de lignes a été atteinte. */
  truncated: boolean;
  /** Lignes touchées par une écriture. */
  affected?: number;
}
export interface TableColumns {
  schema?: string;
  name: string;
  columns: string[];
}

export const AGGREGATES = ['count', 'sum', 'avg', 'min', 'max'] as const;
export type Aggregate = (typeof AGGREGATES)[number];
/** Colonne d'une des tables de la requête : 0 = table de départ, n = n-ième jointure. */
export interface ColumnRef {
  table: number;
  column: string;
}
export interface BuilderSpec {
  from: { schema?: string; name: string };
  joins: { type: 'inner' | 'left'; table: { schema?: string; name: string }; left: ColumnRef; right: string }[];
  /** Vide : toutes les colonnes. `column: '*'` avec `count` compte les lignes. */
  columns: (ColumnRef & { aggregate?: Aggregate })[];
  filters: (ColumnRef & { op: FilterOp; value?: string })[];
  /** `output` désigne une colonne de `columns`. */
  sort: { output: number; dir: 'asc' | 'desc' }[];
  limit: number;
}

export interface SavedQuery {
  id: string;
  database: string;
  text: string;
  at: number;
  /** Présent : requête enregistrée ; absent : entrée d'historique. */
  name?: string;
  ok?: boolean;
}

export interface AuditEntry {
  at: number;
  username: string;
  action: 'insert' | 'update' | 'delete' | 'export' | 'query';
  connection: string;
  target: string;
  /** Identifiant de ligne ou colonnes touchées, jamais les valeurs écrites. */
  detail: string;
}

/** Un tableur exécuterait un texte commençant par = + - @ : on le neutralise, sauf pour les nombres. */
export function csvField(value: unknown): string {
  let text = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(text) && !/^[+-]?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}
/** BOM : sans lui, Excel lit mal les accents. */
export const toCsvText = (columns: string[], rows: unknown[][]) =>
  `\uFEFF${[columns, ...rows].map((r) => r.map(csvField).join(',')).join('\r\n')}\r\n`;
