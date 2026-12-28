import { MongoClient, type Document } from 'mongodb';
import type { ColumnInfo } from '@ologicdb/shared';
import { mongoAdmin } from './mongodbAdmin';
import { mongoData } from './mongodbData';
import { mongoQuery } from './mongodbQuery';
import { NotFoundError, TIMEOUT_MS, type Adapter, type ConnectionConfig } from './types';

const SAMPLE = 100;

export function mongodb(config: ConnectionConfig): Adapter {
  async function run<T>(fn: (client: MongoClient) => Promise<T>): Promise<T> {
    const authority = config.srv ? config.host : `${config.host}:${config.port ?? 27017}`;
    const client = new MongoClient(`mongodb${config.srv ? '+srv' : ''}://${authority}/`, {
      ...(config.username
        ? { auth: { username: config.username, password: config.password }, authSource: config.database || 'admin' }
        : {}),
      ...(config.srv ? {} : { directConnection: true }),
      tls: config.tls || config.srv,
      ...(config.tls && !config.tlsVerify ? { tlsAllowInvalidCertificates: true } : {}),
      serverSelectionTimeoutMS: TIMEOUT_MS,
      connectTimeoutMS: TIMEOUT_MS,
      socketTimeoutMS: config.timeoutMs ?? TIMEOUT_MS,
    });
    try {
      await client.connect();
      return await fn(client);
    } finally {
      await client.close().catch(() => {});
    }
  }

  return {
    ...mongoData(run, config.timeoutMs ?? TIMEOUT_MS),
    ...mongoAdmin(run, config.database || 'admin'),
    ...mongoQuery(run, config.timeoutMs ?? TIMEOUT_MS),

    test: () => run(async (c) => {
      const admin = c.db('admin');
      await admin.command({ listDatabases: 1, nameOnly: true, authorizedDatabases: true });
      return String((await admin.command({ buildInfo: 1 })).version);
    }),

    listDatabases: () =>
      run(async (c) => {
        const res = await c.db('admin').command({ listDatabases: 1, nameOnly: true, authorizedDatabases: true });
        return (res.databases as { name: string }[]).map((d) => d.name).sort();
      }),

    listObjects: (database) =>
      run(async (c) => {
        const list = await c.db(database).listCollections({}, { nameOnly: true, authorizedCollections: true }).toArray();
        return list
          .filter((o) => !o.name.startsWith('system.'))
          .map((o) => ({ name: o.name, kind: o.type === 'view' ? ('view' as const) : ('collection' as const) }))
          .sort((a, b) => a.name.localeCompare(b.name));
      }),

    describe: ({ database, name }) =>
      run(async (c) => {
        const db = c.db(database);
        const [info] = await db.listCollections({ name }, { nameOnly: true }).toArray();
        if (!info) throw new NotFoundError(name);
        const collection = db.collection(name);
        const docs = await collection.aggregate([{ $sample: { size: SAMPLE } }], { maxTimeMS: TIMEOUT_MS }).toArray();
        const indexes = info.type === 'view' ? [] : await collection.indexes();
        return {
          columns: inferColumns(docs),
          indexes: indexes.map((i) => ({
            name: i.name ?? '',
            columns: Object.entries(i.key).map(([field, order]) => `${field} (${order})`),
            unique: !!i.unique || i.name === '_id_',
            primary: i.name === '_id_',
          })),
          keys: [],
          sampled: docs.length,
        };
      }),
  };
}

export function inferColumns(docs: Document[]): ColumnInfo[] {
  const fields = new Map<string, { types: Set<string>; count: number }>();
  for (const doc of docs) {
    for (const [key, value] of Object.entries(doc)) {
      let field = fields.get(key);
      if (!field) fields.set(key, (field = { types: new Set(), count: 0 }));
      field.types.add(bsonType(value));
      field.count++;
    }
  }
  return [...fields].map(([name, f]) => ({
    name,
    type: [...f.types].sort().join(' | '),
    nullable: f.count < docs.length || f.types.has('null'),
    default: null,
    primaryKey: name === '_id',
  }));
}

function bsonType(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (v instanceof Date) return 'date';
  if (typeof v === 'object') return (v as { _bsontype?: string })._bsontype ?? 'object';
  return typeof v;
}
