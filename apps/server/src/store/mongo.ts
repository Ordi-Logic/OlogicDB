import type { AuditEntry } from '@ologicdb/shared';
import { MongoClient } from 'mongodb';
import { DuplicateError, HISTORY_MAX, usernameKey, type ConfigRepository, type Session, type StoredConnection, type StoredQuery, type StoredReport, type StoredUser } from './types';

type UserDoc = StoredUser & { _id: string; usernameKey: string };
type ConnectionDoc = StoredConnection & { _id: string };
type SessionDoc = { _id: string; userId: string; expiresAt: number };

const toUser = ({ _id, usernameKey: _, ...user }: UserDoc): StoredUser => user;
const toConnection = ({ _id, ...connection }: ConnectionDoc): StoredConnection => connection;

export async function mongoRepository(uri: string, database: string): Promise<ConfigRepository> {
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 10_000 });
  try {
    await client.connect();
    await client.db(database).collection('users').createIndex({ usernameKey: 1 }, { unique: true });
    const indexes: [string, Record<string, 1 | -1>][] = [
      ['sessions', { userId: 1 }], ['sessions', { expiresAt: 1 }], ['queries', { userId: 1, connectionId: 1, at: -1, seq: -1 }],
      ['queries', { connectionId: 1 }], ['reports', { userId: 1 }], ['audit', { at: -1, _id: -1 }],
    ];
    for (const [collection, keys] of indexes) await client.db(database).collection(collection).createIndex(keys);
  } catch (err) {
    await client.close().catch(() => {});
    throw err;
  }
  const db = client.db(database);
  const users = db.collection<UserDoc>('users');
  const connections = db.collection<ConnectionDoc>('connections');
  const sessions = db.collection<SessionDoc>('sessions');
  const audit = db.collection<AuditEntry>('audit');
  const settings = db.collection<{ _id: string; value: string }>('settings');
  const queries = db.collection<StoredQuery & { _id: string; seq: number }>('queries');
  const reports = db.collection<StoredReport & { _id: string }>('reports');
  // Départage les requêtes d'une même milliseconde.
  let seq = 0;

  return {
    listUsers: async () => (await users.find().sort({ usernameKey: 1 }).toArray()).map(toUser),
    async getUser(id) {
      const doc = await users.findOne({ _id: id });
      return doc && toUser(doc);
    },
    async findUser(name) {
      const doc = await users.findOne({ usernameKey: usernameKey(name) });
      return doc && toUser(doc);
    },
    async createUser(user) {
      try {
        await users.insertOne({ ...user, _id: user.id, usernameKey: usernameKey(user.username) });
      } catch (err) {
        if ((err as { code?: number }).code === 11000) throw new DuplicateError(user.username);
        throw err;
      }
    },
    async updateUser(user) {
      await users.replaceOne({ _id: user.id }, { ...user, usernameKey: usernameKey(user.username) });
    },
    async deleteUser(id) {
      await sessions.deleteMany({ userId: id });
      await queries.deleteMany({ userId: id });
      await reports.deleteMany({ userId: id });
      await connections.updateMany({}, { $pull: { userIds: id } });
      await users.deleteOne({ _id: id });
    },

    listConnections: async () =>
      (await connections.find().toArray()).map(toConnection).sort((a, b) => a.name.localeCompare(b.name)),
    async getConnection(id) {
      const doc = await connections.findOne({ _id: id });
      return doc && toConnection(doc);
    },
    async saveConnection(c) {
      await connections.replaceOne({ _id: c.id }, c, { upsert: true });
    },
    async deleteConnection(id) {
      await connections.deleteOne({ _id: id });
      await queries.deleteMany({ connectionId: id });
    },

    async createSession(s) {
      await sessions.deleteMany({ expiresAt: { $lt: Date.now() } });
      await sessions.insertOne({ _id: s.tokenHash, userId: s.userId, expiresAt: s.expiresAt });
    },
    async getSession(tokenHash): Promise<Session | null> {
      const doc = await sessions.findOne({ _id: tokenHash, expiresAt: { $gt: Date.now() } });
      return doc && { tokenHash: doc._id, userId: doc.userId, expiresAt: doc.expiresAt };
    },
    async deleteSession(tokenHash) {
      await sessions.deleteOne({ _id: tokenHash });
    },
    async deleteUserSessions(userId, except = '') {
      await sessions.deleteMany({ userId, _id: { $ne: except } });
    },

    listQueries: (userId, connectionId) =>
      queries.find({ userId, connectionId }, { projection: { _id: 0, seq: 0 } }).sort({ at: -1, seq: -1 }).toArray(),
    async addQuery(q) {
      await queries.insertOne({ ...q, _id: q.id, seq: ++seq });
      const old = await queries
        .find({ userId: q.userId, connectionId: q.connectionId, name: { $exists: false } }, { projection: { _id: 1 } })
        .sort({ at: -1, seq: -1 })
        .skip(HISTORY_MAX)
        .toArray();
      if (old.length) await queries.deleteMany({ _id: { $in: old.map((o) => o._id) } });
    },
    async deleteQuery(userId, id) {
      await queries.deleteOne({ _id: id, userId });
    },

    listReports: async (userId) =>
      (await reports.find({ userId }, { projection: { _id: 0 } }).toArray()).sort((a, b) => a.name.localeCompare(b.name)),
    async saveReport(r) {
      await reports.replaceOne({ _id: r.id }, r, { upsert: true });
    },
    async deleteReport(userId, id) {
      await reports.deleteOne({ _id: id, userId });
    },

    async addAudit(entry) {
      await audit.insertOne({ ...entry });
    },
    listAudit: (limit, actions) =>
      audit
        .find(actions ? { action: { $in: [...actions] } } : {}, { projection: { _id: 0 } })
        .sort({ at: -1, _id: -1 })
        .limit(limit)
        .toArray(),

    getSetting: async (key) => (await settings.findOne({ _id: key }))?.value ?? null,
    async saveSetting(key, value) {
      await settings.replaceOne({ _id: key }, { value }, { upsert: true });
    },

    close: () => client.close(),
  };
}
