import type { AuditEntry } from '@ologicdb/shared';
import { MongoClient } from 'mongodb';
import { DuplicateError, usernameKey, type ConfigRepository, type Session, type StoredConnection, type StoredUser } from './types';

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
  } catch (err) {
    await client.close().catch(() => {});
    throw err;
  }
  const db = client.db(database);
  const users = db.collection<UserDoc>('users');
  const connections = db.collection<ConnectionDoc>('connections');
  const sessions = db.collection<SessionDoc>('sessions');
  const audit = db.collection<AuditEntry>('audit');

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

    async addAudit(entry) {
      await audit.insertOne({ ...entry });
    },
    listAudit: (limit) =>
      audit.find({}, { projection: { _id: 0 } }).sort({ at: -1, _id: -1 }).limit(limit).toArray(),

    close: () => client.close(),
  };
}
