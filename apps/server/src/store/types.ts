import type { AuditAction, AuditEntry, ConnectionData, SavedQuery, SavedReport, User } from '@ologicdb/shared';

export interface StoredUser extends User {
  passwordHash: string | null;
  /** Identifiant chez l'annuaire ou le fournisseur SSO ; jamais envoyé au navigateur. */
  externalId?: string;
}
export interface StoredConnection extends ConnectionData {
  id: string;
  passwordEnc: string | null;
  readPasswordEnc: string | null;
  uriEnc?: string | null;
  /** Conservée, mais inutilisable tant qu'elle n'est pas réactivée. */
  disabled?: boolean;
}
export interface StoredQuery extends SavedQuery {
  userId: string;
  connectionId: string;
}
export interface StoredReport extends SavedReport {
  userId: string;
}
export const HISTORY_MAX = 100;
export interface Session {
  tokenHash: string;
  userId: string;
  expiresAt: number;
}

export class DuplicateError extends Error {}

/** Données de configuration d'OlogicDB (SQLite ou MongoDB). */
export interface ConfigRepository {
  listUsers(): Promise<StoredUser[]>;
  getUser(id: string): Promise<StoredUser | null>;
  /** Insensible à la casse. */
  findUser(username: string): Promise<StoredUser | null>;
  /** Lève DuplicateError si le nom est pris. */
  createUser(user: StoredUser): Promise<void>;
  updateUser(user: StoredUser): Promise<void>;
  /** Supprime aussi ses sessions et ses droits sur les connexions. */
  deleteUser(id: string): Promise<void>;

  listConnections(): Promise<StoredConnection[]>;
  getConnection(id: string): Promise<StoredConnection | null>;
  saveConnection(connection: StoredConnection): Promise<void>;
  deleteConnection(id: string): Promise<void>;

  createSession(session: Session): Promise<void>;
  getSession(tokenHash: string): Promise<Session | null>;
  deleteSession(tokenHash: string): Promise<void>;
  deleteUserSessions(userId: string, exceptTokenHash?: string): Promise<void>;

  /** Historique et requêtes enregistrées d'un utilisateur, les plus récentes d'abord. */
  listQueries(userId: string, connectionId: string): Promise<StoredQuery[]>;
  /** L'historique (sans `name`) est borné à HISTORY_MAX par utilisateur et connexion. */
  addQuery(query: StoredQuery): Promise<void>;
  deleteQuery(userId: string, id: string): Promise<void>;

  /** Rapports d'un utilisateur, par nom. */
  listReports(userId: string): Promise<StoredReport[]>;
  /** Crée ou remplace. */
  saveReport(report: StoredReport): Promise<void>;
  deleteReport(userId: string, id: string): Promise<void>;

  addAudit(entry: AuditEntry): Promise<void>;
  /** Les plus récentes d'abord. */
  listAudit(limit: number, actions?: readonly AuditAction[]): Promise<AuditEntry[]>;

  getSetting(key: string): Promise<string | null>;
  saveSetting(key: string, value: string): Promise<void>;

  close(): Promise<void>;
}

export const usernameKey = (username: string) => username.toLocaleLowerCase('en-US');
