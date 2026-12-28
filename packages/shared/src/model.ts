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
