import type { AuditEntry, ConnectionData, User } from '@ologicdb/shared';

export interface StoredUser extends User {
  passwordHash: string | null;
}
export interface StoredConnection extends ConnectionData {
  id: string;
  passwordEnc: string | null;
}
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

  addAudit(entry: AuditEntry): Promise<void>;
  /** Les plus récentes d'abord. */
  listAudit(limit: number): Promise<AuditEntry[]>;

  close(): Promise<void>;
}

export const usernameKey = (username: string) => username.toLocaleLowerCase('en-US');
