import { mkdirSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { DuplicateError, HISTORY_MAX, usernameKey, type ConfigRepository, type Session, type StoredConnection, type StoredReport, type StoredUser } from './types';

const SCHEMA = `
  create table if not exists users (id text primary key, username_key text not null unique, data text not null);
  create table if not exists connections (id text primary key, data text not null);
  create table if not exists audit (id integer primary key autoincrement, data text not null);
  create table if not exists queries (id text primary key, user_id text not null, connection_id text not null, at integer not null, named integer not null, data text not null);
  create table if not exists reports (id text primary key, user_id text not null, data text not null);
  create table if not exists settings (key text primary key, data text not null);
  create table if not exists sessions (token_hash text primary key, user_id text not null, expires_at integer not null);
  create index if not exists reports_owner on reports (user_id);
  create index if not exists sessions_user on sessions (user_id);
  create index if not exists sessions_expiry on sessions (expires_at);
  create index if not exists queries_owner on queries (user_id, connection_id, at);
  create index if not exists queries_connection on queries (connection_id);
`;

export function sqliteRepository(file: string): ConfigRepository {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.exec(SCHEMA);

  const one = <T>(sql: string, ...params: unknown[]): T | null => {
    const row = db.prepare(sql).get(...params) as { data: string } | undefined;
    return row ? (JSON.parse(row.data) as T) : null;
  };
  const many = <T>(sql: string): T[] => (db.prepare(sql).all() as { data: string }[]).map((r) => JSON.parse(r.data) as T);

  return {
    listUsers: async () => many<StoredUser>('select data from users order by username_key'),
    getUser: async (id) => one<StoredUser>('select data from users where id = ?', id),
    findUser: async (name) => one<StoredUser>('select data from users where username_key = ?', usernameKey(name)),
    async createUser(user) {
      try {
        db.prepare('insert into users values (?, ?, ?)').run(user.id, usernameKey(user.username), JSON.stringify(user));
      } catch (err) {
        if ((err as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE') throw new DuplicateError(user.username);
        throw err;
      }
    },
    async updateUser(user) {
      db.prepare('update users set data = ? where id = ?').run(JSON.stringify(user), user.id);
    },
    async deleteUser(id) {
      db.transaction(() => {
        db.prepare('delete from users where id = ?').run(id);
        db.prepare('delete from sessions where user_id = ?').run(id);
        db.prepare('delete from queries where user_id = ?').run(id);
        db.prepare('delete from reports where user_id = ?').run(id);
        for (const c of many<StoredConnection>('select data from connections')) {
          if (!c.userIds.includes(id)) continue;
          c.userIds = c.userIds.filter((u) => u !== id);
          db.prepare('update connections set data = ? where id = ?').run(JSON.stringify(c), c.id);
        }
      })();
    },

    listConnections: async () =>
      many<StoredConnection>('select data from connections').sort((a, b) => a.name.localeCompare(b.name)),
    getConnection: async (id) => one<StoredConnection>('select data from connections where id = ?', id),
    async saveConnection(c) {
      db.prepare('insert into connections values (?, ?) on conflict(id) do update set data = excluded.data').run(c.id, JSON.stringify(c));
    },
    async deleteConnection(id) {
      db.prepare('delete from connections where id = ?').run(id);
      db.prepare('delete from queries where connection_id = ?').run(id);
    },

    async createSession(s) {
      db.prepare('delete from sessions where expires_at < ?').run(Date.now());
      db.prepare('insert into sessions values (?, ?, ?)').run(s.tokenHash, s.userId, s.expiresAt);
    },
    async getSession(tokenHash) {
      const row = db
        .prepare('select token_hash as tokenHash, user_id as userId, expires_at as expiresAt from sessions where token_hash = ?')
        .get(tokenHash) as Session | undefined;
      return row && row.expiresAt > Date.now() ? row : null;
    },
    async deleteSession(tokenHash) {
      db.prepare('delete from sessions where token_hash = ?').run(tokenHash);
    },
    async deleteUserSessions(userId, except = '') {
      db.prepare('delete from sessions where user_id = ? and token_hash <> ?').run(userId, except);
    },

    listQueries: async (userId, connectionId) =>
      (db.prepare('select data from queries where user_id = ? and connection_id = ? order by at desc, rowid desc').all(userId, connectionId) as { data: string }[])
        .map((r) => JSON.parse(r.data)),
    async addQuery(q) {
      db.prepare('insert into queries values (?, ?, ?, ?, ?, ?)').run(q.id, q.userId, q.connectionId, q.at, q.name ? 1 : 0, JSON.stringify(q));
      db.prepare(
        `delete from queries where id in (select id from queries where user_id = ? and connection_id = ? and named = 0
          order by at desc, rowid desc limit -1 offset ${HISTORY_MAX})`,
      ).run(q.userId, q.connectionId);
    },
    async deleteQuery(userId, id) {
      db.prepare('delete from queries where id = ? and user_id = ?').run(id, userId);
    },

    listReports: async (userId) =>
      (db.prepare('select data from reports where user_id = ?').all(userId) as { data: string }[])
        .map((r) => JSON.parse(r.data) as StoredReport)
        .sort((a, b) => a.name.localeCompare(b.name)),
    async saveReport(r) {
      db.prepare('insert into reports values (?, ?, ?) on conflict(id) do update set data = excluded.data').run(r.id, r.userId, JSON.stringify(r));
    },
    async deleteReport(userId, id) {
      db.prepare('delete from reports where id = ? and user_id = ?').run(id, userId);
    },

    async addAudit(entry) {
      db.prepare('insert into audit (data) values (?)').run(JSON.stringify(entry));
    },
    listAudit: async (limit, actions) => {
      const where = actions ? `where json_extract(data, '$.action') in (${actions.map(() => '?').join(', ')})` : '';
      const rows = db.prepare(`select data from audit ${where} order by id desc limit ?`).all(...(actions ?? []), limit);
      return (rows as { data: string }[]).map((r) => JSON.parse(r.data));
    },

    getSetting: async (key) => (db.prepare('select data from settings where key = ?').get(key) as { data: string } | undefined)?.data ?? null,
    async saveSetting(key, value) {
      db.prepare('insert into settings values (?, ?) on conflict(key) do update set data = excluded.data').run(key, value);
    },

    close: async () => void db.close(),
  };
}
