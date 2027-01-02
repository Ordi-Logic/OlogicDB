import type { CollectionOptions, VALIDATION_ACTIONS, VALIDATION_LEVELS } from './mongo';
// Sans dépendance : importé par le navigateur, où zod n'a pas sa place (CSP sans eval).
export * from './mongo';
export * from './mongoFilter';
export * from './mongoTree';
export * from './mongoUri';
export const ENGINES = ['postgres', 'mysql', 'mariadb', 'mssql', 'oracle', 'sqlite', 'mongodb'] as const;
export type Engine = (typeof ENGINES)[number];
export const DEFAULT_PORTS: Record<Engine, number | undefined> = {
  postgres: 5432, mysql: 3306, mariadb: 3306, mssql: 1433, oracle: 1521, mongodb: 27017, sqlite: undefined,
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
  /** L'assistant IA lui est proposé sur cette connexion. */
  assistant: boolean;
  /** Transmis aux seuls administrateurs : les autres ne reçoivent pas la connexion. */
  disabled?: boolean;
}
export interface Capabilities {
  schemas: boolean;
  documents: boolean;
}
export const CAPABILITIES: Record<Engine, Capabilities> = {
  postgres: { schemas: true, documents: false },
  mssql: { schemas: true, documents: false },
  mysql: { schemas: false, documents: false },
  // Une « base » Oracle est déjà un schéma.
  oracle: { schemas: false, documents: false },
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
  /** Rempli par le moteur : identité, `auto_increment` ou séquence. */
  autoIncrement?: boolean;
  /** Valeur par défaut écrite en SQL, quand `default` ne l'est pas. */
  defaultSql?: string;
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
  /** Présent seulement si la table visée est dans un autre schéma (MySQL : une autre base). */
  refSchema?: string;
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

/** Au-delà, les tables restantes sont absentes du diagramme et de la comparaison. */
export const SCHEMA_MAX_TABLES = 300;
export interface SchemaTable {
  schema?: string;
  name: string;
  columns: ColumnInfo[];
  indexes: IndexInfo[];
  keys: KeyInfo[];
  /** Le catalogue n'a pas pu être lu (module de table virtuelle absent…). */
  unreadable?: boolean;
}
/** Structure d'une base SQL entière. */
export interface DatabaseSchema {
  tables: SchemaTable[];
  views: { schema?: string; name: string }[];
  truncated: boolean;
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
  /** Types des colonnes, dans le même ordre, quand le moteur les fournit. */
  types?: string[];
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

export const REPORT_AGGREGATES = ['sum', 'count', 'countDistinct', 'avg', 'min', 'max'] as const;
export type ReportAggregate = (typeof REPORT_AGGREGATES)[number];
export const DATE_BUCKETS = ['day', 'month', 'quarter', 'year'] as const;
export type DateBucket = (typeof DATE_BUCKETS)[number];
export const REPORT_FORMATS = ['auto', 'number', 'currency', 'date'] as const;
export type ReportFormat = (typeof REPORT_FORMATS)[number];
export const CHART_TYPES = ['bar', 'line', 'pie'] as const;
export type ChartType = (typeof CHART_TYPES)[number];
export const PAPER_SIZES = ['letter', 'a4'] as const;
export const CURRENCIES = ['CAD', 'USD', 'EUR'] as const;
export const REPORT_MAX_SOURCES = 10;
export const REPORT_MAX_GROUPS = 3;
/** Lignes lues dans une source, après ses filtres. Au-delà, le rapport est refusé, jamais coupé. */
export const REPORT_MAX_SOURCE_ROWS = 100_000;
export const REPORT_MAX_JOINED_ROWS = 200_000;
/** Lignes de détail affichées, et aussi nombre de groupes. */
export const REPORT_MAX_DETAIL_ROWS = 10_000;

export interface ReportSource {
  connectionId: string;
  db: string;
  schema?: string;
  name: string;
}
/** `source` est la position dans `sources`. */
export interface ReportRef {
  source: number;
  column: string;
}
/** `joins[i]` rattache la source i + 1 à l'une des précédentes. */
export interface ReportJoin {
  type: 'inner' | 'left';
  on: { left: ReportRef; right: string }[];
}
export interface ReportColumn extends ReportRef {
  label: string;
  format: ReportFormat;
}
export interface ReportGroup extends ReportColumn {
  bucket?: DateBucket;
  dir: 'asc' | 'desc';
}
/** `column: '*'` avec `count` compte les lignes. */
export interface ReportMeasure extends ReportColumn {
  fn: ReportAggregate;
}
export interface ReportSpec {
  sources: ReportSource[];
  joins: ReportJoin[];
  columns: ReportColumn[];
  filters: (ReportRef & { op: FilterOp; value?: string })[];
  groups: ReportGroup[];
  measures: ReportMeasure[];
  /** Tri du détail ; `column` désigne une colonne de `columns`. */
  sort: { column: number; dir: 'asc' | 'desc' }[];
  summaryOnly: boolean;
  title: string;
  subtitle: string;
  footer: string;
  paper: (typeof PAPER_SIZES)[number];
  landscape: boolean;
  currency: (typeof CURRENCIES)[number];
  /** Sur le premier niveau de groupe ; `measure` désigne un calcul de `measures`. */
  chart?: { type: ChartType; measure: number };
}
/** La racine porte les totaux généraux ; `rows` n'est rempli qu'au dernier niveau. */
export interface ReportNode {
  key: Scalar;
  count: number;
  /** Un résultat par calcul ; les décimaux exacts sont en texte. */
  values: Scalar[];
  groups: ReportNode[];
  rows: Cell[][];
}
export interface ReportResult {
  root: ReportNode;
  durationMs: number;
}
export interface SavedReport {
  id: string;
  name: string;
  updatedAt: number;
  spec: ReportSpec;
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

export const DATA_ACTIONS = ['insert', 'update', 'delete', 'export', 'query', 'import', 'ddl', 'dbuser', 'ai', 'report'] as const;
export const SECURITY_ACTIONS = ['login', 'login_failed', 'user', 'connection', 'settings'] as const;
export const AUDIT_CATEGORIES = ['data', 'security'] as const;
export type AuditAction = (typeof DATA_ACTIONS)[number] | (typeof SECURITY_ACTIONS)[number];

export interface AuditEntry {
  at: number;
  username: string;
  action: AuditAction;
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

export const IMPORT_MAX_ROWS = 100_000;
/** Taille maximale du fichier importé, en caractères. */
export const IMPORT_MAX_SIZE = 10 * 1024 * 1024;
export const GRANT_LEVELS = ['read', 'write', 'all'] as const;
export type GrantLevel = (typeof GRANT_LEVELS)[number];

export type DefaultSpec = { kind: 'value'; value: string } | { kind: 'now' };
export interface ColumnSpec {
  name: string;
  type: string;
  nullable: boolean;
  primaryKey: boolean;
  autoIncrement: boolean;
  default?: DefaultSpec;
}
interface Target {
  schema?: string;
  name: string;
}
interface Account {
  username: string;
  /** MySQL et MariaDB : un compte est le couple utilisateur@hôte. */
  host?: string;
}
export type AdminOp =
  | { kind: 'createDatabase'; name: string; /** MongoDB : une base n'existe qu'avec une collection. */ collection?: string }
  | { kind: 'dropDatabase'; name: string }
  /** `options` : MongoDB seulement. */
  | (Target & { kind: 'createTable'; columns: ColumnSpec[]; options?: CollectionOptions })
  | (Target & { kind: 'setValidation'; validator: string; level: (typeof VALIDATION_LEVELS)[number]; action: (typeof VALIDATION_ACTIONS)[number] })
  | (Target & { kind: 'renameTable'; to: string })
  | (Target & { kind: 'truncateTable' | 'dropTable' | 'dropView' })
  | (Target & { kind: 'addColumn'; column: ColumnSpec })
  /** Seules les propriétés présentes sont modifiées ; `default: null` retire la valeur par défaut. */
  | (Target & { kind: 'alterColumn'; column: string; type?: string; nullable?: boolean; default?: DefaultSpec | null })
  | (Target & { kind: 'renameColumn'; column: string; to: string })
  | (Target & { kind: 'dropColumn'; column: string })
  /** `sparse`, `ttl` (secondes) et `options` (JSON) : MongoDB seulement. */
  | (Target & { kind: 'createIndex'; index: string; columns: { name: string; dir: 'asc' | 'desc' }[]; unique: boolean; sparse?: boolean; ttl?: number; options?: string })
  /** MongoDB : remplace la source et le pipeline d'une vue. */
  | (Target & { kind: 'updateView'; definition: string; source: string })
  | (Target & { kind: 'dropIndex'; index: string })
  /** SQL : `definition` est un SELECT. MongoDB : un pipeline JSON appliqué à `source`. */
  | (Target & { kind: 'createView'; definition: string; source?: string })
  | (Account & { kind: 'createUser'; password: string })
  | (Account & { kind: 'setPassword'; password: string })
  | (Account & { kind: 'dropUser' })
  | (Account & { kind: 'revoke' })
  | (Account & { kind: 'grant'; level: GrantLevel });
export type AdminKind = AdminOp['kind'];

const TABLE_OPS: AdminKind[] = ['createTable', 'renameTable', 'truncateTable', 'dropTable', 'createIndex', 'dropIndex', 'createView', 'dropView'];
const COLUMN_OPS: AdminKind[] = ['addColumn', 'renameColumn', 'dropColumn'];
const DATABASE_OPS: AdminKind[] = ['createDatabase', 'dropDatabase'];
const USER_OPS: AdminKind[] = ['createUser', 'setPassword', 'dropUser', 'grant', 'revoke'];
const SERVER: AdminKind[] = [...TABLE_OPS, ...COLUMN_OPS, 'alterColumn', ...DATABASE_OPS, ...USER_OPS];

export const ADMIN_SUPPORT: Record<Engine, readonly AdminKind[]> = {
  postgres: SERVER,
  mysql: SERVER,
  mariadb: SERVER,
  mssql: SERVER,
  oracle: SERVER,
  sqlite: [...TABLE_OPS, ...COLUMN_OPS],
  mongodb: [...TABLE_OPS, 'updateView', 'setValidation', ...DATABASE_OPS, ...USER_OPS],
};
/** Réservées aux administrateurs : elles dépassent le contenu d'une base. */
export const ADMIN_ONLY: readonly AdminKind[] = [...DATABASE_OPS, ...USER_OPS];

/** Nom à retaper pour confirmer une action qui détruit quelque chose ; null sinon. */
export function destroys(op: AdminOp): string | null {
  switch (op.kind) {
    case 'dropDatabase':
    case 'dropTable':
    case 'dropView':
    case 'truncateTable':
      return op.name;
    case 'dropColumn':
      return op.column;
    case 'dropIndex':
      return op.index;
    case 'dropUser':
      return op.username;
    default:
      return null;
  }
}

/** Base d'un serveur SQL ; null : le compte de la connexion ne permet pas de le savoir. */
export interface SqlDatabaseInfo {
  name: string;
  size: number | null;
  tables: number | null;
  system: boolean;
}
export interface SqlServerInfo {
  version: string;
  edition: string | null;
  host: string | null;
  /** En secondes. */
  uptime: number | null;
  connections: number | null;
  maxConnections: number | null;
}
/** Requête en cours d'exécution sur le serveur. */
export interface SqlSession {
  id: string;
  user: string;
  database: string;
  client: string;
  status: string;
  seconds: number;
  query: string;
}
/** Table ou vue d'une base ; `rows` est l'estimation du moteur, sauf sous SQLite. */
export interface SqlTableStats {
  schema?: string;
  name: string;
  kind: 'table' | 'view';
  rows: number | null;
  size: number | null;
  indexSize: number | null;
}

export interface DbUser {
  username: string;
  host?: string;
  /** Attributs propres au moteur : rôles, super-utilisateur, compte désactivé… */
  details: string;
}

/** Rôle donné à un compte externe qu'aucun groupe ne désigne ; 'none' : accès refusé. */
export const DEFAULT_ROLES = ['none', 'reader', 'editor'] as const;
export interface RoleMapping {
  defaultRole: (typeof DEFAULT_ROLES)[number];
  adminGroup: string;
  editorGroup: string;
  readerGroup: string;
}
export interface LdapSettings extends RoleMapping {
  enabled: boolean;
  url: string;
  startTls: boolean;
  tlsVerify: boolean;
  bindDn: string;
  baseDn: string;
  /** `{{username}}` est remplacé par l'identifiant saisi, échappé. */
  userFilter: string;
  /** Facultatif, pour les annuaires sans attribut memberOf. */
  groupBaseDn: string;
  groupFilter: string;
}
export interface OidcSettings extends RoleMapping {
  enabled: boolean;
  /** Texte du bouton de connexion. */
  label: string;
  issuer: string;
  clientId: string;
  /** Adresse publique d'OlogicDB, d'où se déduit l'URL de retour. */
  publicUrl: string;
  scopes: string;
  groupsClaim: string;
}
/** Vue envoyée à l'interface : les secrets n'en sortent jamais. */
export interface AuthSettingsView {
  ldap: LdapSettings & { hasBindPassword: boolean };
  oidc: OidcSettings & { hasClientSecret: boolean };
}
/** Fonctionnalités réservées à l'édition Pro. */
export const PRO_FEATURES = ['external-auth', 'audit-full', 'schema-tools', 'ai-assistant', 'reports-federation'] as const;
export type LicenseFeature = (typeof PRO_FEATURES)[number];
/** Jours du journal affichés en édition Community ; tout reste enregistré. */
export const COMMUNITY_AUDIT_DAYS = 7;
export interface LicenseInfo {
  edition: 'community' | 'pro';
  features: LicenseFeature[];
}
/** `outdated` : cette version a été publiée après la fin des mises à jour de la licence. */
export type LicenseState = 'community' | 'active' | 'grace' | 'expired' | 'outdated';
export interface LicenseView extends LicenseInfo {
  state: LicenseState;
  licensedTo: string | null;
  expiresAt: string | null;
  supportUntil: string | null;
  releaseDate: string;
  instanceId: string;
  checkin: { enabled: boolean; last: { at: number; result: string } | null };
}

export interface AuthProviders {
  ldap: boolean;
  oidc: { label: string } | null;
}
export const OIDC_CALLBACK_PATH = '/api/auth/oidc/callback';

export const AI_PROVIDERS = ['anthropic', 'openai'] as const;
export const AI_DEFAULT_MODEL = 'claude-opus-5-6';
export interface AiSettings {
  enabled: boolean;
  /** `openai` : tout serveur compatible avec cette API, y compris un modèle local. */
  provider: (typeof AI_PROVIDERS)[number];
  /** Vide : l'adresse officielle d'Anthropic. */
  baseUrl: string;
  model: string;
}
export interface AiSettingsView extends AiSettings {
  hasApiKey: boolean;
}
export interface AiPrompt {
  system: string;
  message: string;
  /** Le schéma est trop grand : une partie des tables n'est pas envoyée. */
  partial: boolean;
}
export interface AiSuggestion {
  query: string;
  explanation: string;
  partial: boolean;
}

export * from './schemaDiff';

/** Étape d'un plan d'exécution SQL estimé. */
export interface PlanNode {
  operation: string;
  table?: string;
  index?: string;
  /** Estimations du moteur, quand il en donne. */
  rows?: number;
  cost?: number;
  /** Toute la table, ou tout un index, est parcouru. */
  fullScan: boolean;
  children: PlanNode[];
}
export interface SqlPlan {
  nodes: PlanNode[];
  /** Plan tel que le moteur le donne. */
  raw: string;
}

/** `file` : fichier à télécharger ; `server` : sur le disque du serveur SQL ; null : outils absents. */
export interface BackupSupport {
  mode: 'file' | 'server' | null;
}
