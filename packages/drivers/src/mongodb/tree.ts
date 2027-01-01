import { EJSON } from 'bson';
import type { Document, MongoClient } from 'mongodb';
import {
  MONGO_STATS_MAX, SCHEMA_SAMPLE, SYSTEM_DATABASES, VALUES_MAX, WRITE_STAGES, type MongoCollection, type MongoIndex, type MongoCollectionList, type MongoCollectionStats,
  type MongoField, type MongoFindResult, type MongoSort, type MongoStats,
} from '@ologicdb/shared/model';
import type { Values } from '@ologicdb/shared';
import { cancellable } from '../run';
import { DataError, NotFoundError, type DocumentAccess, type DocumentQuery, type DocumentUser, type ObjectRef } from '../types';
import type { Run } from './client';
import { discard } from './trash';
import { idKey, parseKey, toPage } from './data';
import { parse, stringify } from './ejson';
import { assertSafe } from './guard';
import { bsonType } from './index';

const UNAUTHORIZED = 13;
const PARALLEL = 8;
const FIELD_SAMPLE = 100;
const FIELD_DEPTH = 4;
/** Au-delà, un document est abrégé et ne peut pas être modifié. */
const MAX_DOCUMENT = 1_000_000;

const toCollection = (info: Document): MongoCollection => {
  const options = (info.options ?? {}) as { viewOn?: string; capped?: boolean };
  return {
    name: info.name as string,
    type: info.type as string,
    ...(options.viewOn ? { options: { viewOn: options.viewOn } } : {}),
    ...(options.capped ? { capped: true } : {}),
  };
};

/** Détails des collections ; `restricted` quand le compte n'obtient que les noms. */
async function listed(client: MongoClient, database: string, filter: Document = {}): Promise<{ list: Document[]; restricted: boolean }> {
  const db = client.db(database);
  try {
    // Sans `nameOnly` : la source des vues est dans leurs options.
    return { list: await db.listCollections(filter).toArray(), restricted: false };
  } catch (err) {
    if ((err as { code?: number }).code !== UNAUTHORIZED) throw err;
    const list = await db.listCollections(filter, { nameOnly: true, authorizedCollections: true }).toArray();
    return { list, restricted: true };
  }
}

async function inParallel<T, R>(items: T[], task: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(PARALLEL, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await task(items[i]!);
      }
    }),
  );
  return results;
}

/** Statistiques d'une collection, additionnées sur les shards ; null si elles sont refusées. */
async function collectionStats(client: MongoClient, database: string, name: string, timeoutMs: number): Promise<MongoStats | null> {
  try {
    const parts = await client.db(database).collection(name).aggregate([{ $collStats: { storageStats: {} } }], { maxTimeMS: timeoutMs }).toArray();
    const sum = (key: string) => parts.reduce((total, p) => total + Number((p.storageStats as Document)[key] ?? 0), 0);
    // Les séries temporelles comptent des paquets, pas des documents.
    const count = parts.every((p) => (p.storageStats as Document).count !== undefined) ? sum('count') : null;
    const size = sum('size');
    return {
      count, size, avgSize: count ? Math.round(size / count) : 0,
      storageSize: sum('storageSize'), indexes: Number((parts[0]?.storageStats as Document | undefined)?.nindexes ?? 0), indexSize: sum('totalIndexSize'),
    };
  } catch {
    return null;
  }
}

export function parseFilter(text: string, user: DocumentUser): Document {
  if (!text.trim()) return {};
  let filter: unknown;
  try {
    filter = parse(text);
  } catch (err) {
    throw new DataError('invalid_query', (err as Error).message);
  }
  if (!filter || typeof filter !== 'object' || Array.isArray(filter) || '_bsontype' in filter) throw new DataError('invalid_query');
  assertSafe(filter, user);
  return filter as Document;
}

/** `_id` en dernier critère : sans lui, des ex æquo changeraient de page. */
export function order(sort: MongoSort[]): Record<string, 1 | -1> {
  const result: Record<string, 1 | -1> = {};
  for (const { field, dir } of sort) {
    if (field.startsWith('$')) throw new DataError('invalid_column', field);
    result[field] = dir === 'asc' ? 1 : -1;
  }
  result._id ??= 1;
  return result;
}

/** Chemin d'un champ à modifier : jamais un opérateur, ni l'identifiant. */
export function fieldPath(path: string): string {
  if (path.split('.').some((part) => !part || part.startsWith('$')) || path === '_id' || path.startsWith('_id.')) {
    throw new DataError('invalid_column', path);
  }
  return path;
}

export function identifiers(keys: Values[]): Document {
  const ids = keys.map((k) => (parseKey(k)._id as { $eq: unknown }).$eq);
  // Dans `$in`, une expression régulière désignerait tout ce qui lui correspond.
  if (ids.some((id) => id instanceof RegExp || (id as { _bsontype?: string } | null)?._bsontype === 'BSONRegExp')) throw new DataError('not_editable');
  return { _id: { $in: ids } };
}

/** Abrège les champs volumineux d'un document trop gros pour être affiché ; `whole` : rien n'a été retiré. */
function shorten(doc: Document): { text: string; whole: boolean } {
  const text = stringify(doc);
  if (text.length <= MAX_DOCUMENT) return { text, whole: true };
  const entries = Object.entries(doc).map(([key, value]) => {
    const size = stringify(value).length;
    return [key, size > 1000 && key !== '_id' ? `… (${size})` : value] as const;
  });
  const short = stringify(Object.fromEntries(entries));
  return { text: short, whole: short === text };
}

export function mongoTree(run: Run, interruptible: Run, timeoutMs: number): Omit<DocumentAccess, 'stream' | 'affected' | 'batch' | 'load' | 'explain' | 'files' | 'upload' | 'download' | 'updateFile' | 'removeFiles' | 'orphans' | 'serverStatus' | 'operations' | 'killOperation' | 'accounts' | 'roles' | 'manageAccount' | 'trash' | 'configureTrash' | 'restoreTrash' | 'purgeTrash' | 'dump' | 'restore'> {
  const options = { maxTimeMS: timeoutMs, promoteValues: false };

  async function find(client: MongoClient, ref: ObjectRef, query: DocumentQuery, user: DocumentUser): Promise<MongoFindResult> {
    const collection = client.db(ref.database).collection(ref.name);
    const filter = parseFilter(query.filter, user);
    const sort = order(query.sort);
    // Lecture par position : seulement sur tout le contenu trié par _id, où l'index donne l'ordre de tous les types.
    const keyset = Object.keys(filter).length === 0 && Object.keys(sort).join() === '_id';
    let docs: Document[] | null = null;
    if (keyset && query.after) {
      const last = (parse(query.after) as { v: unknown }).v;
      const cursor = collection.find({}, options).sort(sort).hint({ _id: 1 });
      try {
        // `min` inclut la borne (on la retire), `max` l'exclut.
        const found = await (sort._id === 1 ? cursor.min({ _id: last }) : cursor.max({ _id: last })).limit(query.limit + 2).toArray();
        docs = found[0] && stringify(found[0]._id) === stringify(last) ? found.slice(1) : found;
      } catch {
        // Vue, collection sans index _id : on compte depuis le début.
      }
    }
    docs ??= await collection.find(filter, options).sort(sort).skip(query.offset).limit(query.limit + 1).toArray();
    const page = docs.slice(0, query.limit);
    const hasMore = docs.length > query.limit;
    const shown = page.map(shorten);
    return {
      documents: shown.map((s) => s.text),
      keys: page.map((d, i) => (d._id === undefined || !shown[i]!.whole ? null : idKey(d._id))),
      hasMore,
      ...(keyset && hasMore && page.at(-1)?._id !== undefined ? { next: EJSON.stringify({ v: page.at(-1)!._id }, { relaxed: false }) } : {}),
    };
  }

  return {
    collections: (database) =>
      run(async (c): Promise<MongoCollectionList> => {
        const { list, restricted } = await listed(c, database);
        return { collections: list.map(toCollection), restricted };
      }),

    databases: () =>
      run(async (c) => {
        const { databases } = await c.db('admin').command({ listDatabases: 1, authorizedDatabases: true });
        const result = await inParallel(databases as { name: string; sizeOnDisk?: number }[], async ({ name, sizeOnDisk }) => {
          let collections: number | null = null;
          try {
            const list = await c.db(name).listCollections({}, { nameOnly: true, authorizedCollections: true }).toArray();
            collections = list.filter((o) => !o.name.startsWith('system.')).length;
          } catch {
            // Base visible mais dont le contenu est refusé.
          }
          return { name, size: Number(sizeOnDisk ?? 0), collections, system: SYSTEM_DATABASES.includes(name) };
        });
        return result.sort((a, b) => a.name.localeCompare(b.name));
      }),

    stats: (database) =>
      run(async (c) => {
        const { list } = await listed(c, database);
        let read = 0;
        const collections = await inParallel(list.map(toCollection), async ({ name, type }): Promise<MongoCollectionStats> => {
          const wanted = type !== 'view' && read++ < MONGO_STATS_MAX;
          return { name, type, stats: wanted ? await collectionStats(c, database, name, timeoutMs) : null };
        });
        return { collections, truncated: read > MONGO_STATS_MAX };
      }),

    info: ({ database, name }) =>
      run(async (c) => {
        const { list } = await listed(c, database, { name });
        const info = list[0];
        if (!info) throw new NotFoundError(name);
        const raw = (info.options ?? {}) as { viewOn?: string; pipeline?: unknown; capped?: boolean };
        const { viewOn, pipeline, ...rest } = raw;
        return {
          type: info.type as string,
          capped: !!raw.capped,
          options: stringify(rest),
          ...(viewOn ? { viewOn, pipeline: stringify(pipeline ?? []) } : {}),
          stats: info.type === 'view' ? null : await collectionStats(c, database, name, timeoutMs),
        };
      }),

    fields: ({ database, name }) =>
      run(async (c) => {
        const docs = await c.db(database).collection(name).aggregate([{ $sample: { size: FIELD_SAMPLE } }], options).toArray();
        const fields = new Map<string, Set<string>>();
        const walk = (doc: Document, prefix: string, depth: number) => {
          for (const [key, value] of Object.entries(doc)) {
            const path = prefix + key;
            const types = fields.get(path) ?? new Set<string>();
            fields.set(path, types);
            for (const v of [value, ...(Array.isArray(value) ? value : [])]) types.add(typeName(v));
            if (depth < FIELD_DEPTH && typeName(value) === 'object') walk(value as Document, `${path}.`, depth + 1);
          }
        };
        for (const doc of docs) walk(doc, '', 1);
        return [...fields].map(([path, types]): MongoField => ({ path, types: [...types].sort() }));
      }),

    schema: ({ database, name }) =>
      run(async (c) => {
        const docs = await c.db(database).collection(name).aggregate([{ $sample: { size: SCHEMA_SAMPLE } }], options).toArray();
        const fields = new Map<string, { present: number; types: Map<string, number> }>();
        const walk = (doc: Document, prefix: string, depth: number) => {
          for (const [key, value] of Object.entries(doc)) {
            const path = prefix + key;
            let field = fields.get(path);
            if (!field) fields.set(path, (field = { present: 0, types: new Map() }));
            field.present++;
            const type = schemaType(value);
            field.types.set(type, (field.types.get(type) ?? 0) + 1);
            if (depth < FIELD_DEPTH && type === 'object') walk(value as Document, `${path}.`, depth + 1);
          }
        };
        for (const doc of docs) walk(doc, '', 1);
        return {
          sampled: docs.length,
          fields: [...fields].map(([path, f]) => ({ path, present: f.present, types: [...f.types].sort((a, b) => b[1] - a[1]) })),
        };
      }),

    values: ({ database, name }, field) =>
      run(async (c) => {
        if (field.split('.').some((part) => !part || part.startsWith('$'))) throw new DataError('invalid_column', field);
        const groups = await c.db(database).collection(name).aggregate([
          { $match: { [field]: { $exists: true } } },
          // Un tableau compte par élément, comme un filtre d'égalité.
          { $unwind: `$${field}` },
          { $group: { _id: `$${field}`, count: { $sum: 1 } } },
          { $sort: { count: -1, _id: 1 } },
          { $limit: VALUES_MAX },
        ], { ...options, allowDiskUse: true }).toArray();
        return groups.map((g) => ({ value: stringify(g._id, 0), count: Number(g.count) }));
      }),

    find: (ref, query, user) => run((c) => find(c, ref, query, user)),

    compact: ({ database, name }) =>
      run(async (c) => {
        const size = async () => (await collectionStats(c, database, name, timeoutMs))?.storageSize ?? 0;
        const before = await size();
        const result = await c.db(database).command({ compact: name });
        return { freed: Number(result.bytesFreed ?? Math.max(0, before - (await size()))) };
      }),

    indexes: ({ database, name }) =>
      run(async (c) => {
        const list = await c.db(database).collection(name).indexes({ promoteValues: true });
        return list.map(({ name: index, key, unique, sparse, expireAfterSeconds, v, ns, ...rest }): MongoIndex => ({
          name: index ?? '',
          keys: Object.entries(key as Record<string, number | string>),
          unique: !!unique || index === '_id_',
          sparse: !!sparse,
          ...(expireAfterSeconds === undefined ? {} : { ttl: Number(expireAfterSeconds) }),
          options: Object.keys(rest).length ? stringify(rest) : '',
        }));
      }),

    modify: ({ database, name }, keys, { set, unset }) => {
      const filter = identifiers(keys);
      let update: Document;
      if (set) {
        let value: unknown;
        try {
          value = parse(set.value);
        } catch (err) {
          throw new DataError('invalid_document', (err as Error).message);
        }
        update = { $set: { [fieldPath(set.path)]: value } };
      } else {
        update = { $unset: { [fieldPath(unset ?? '')]: '' } };
      }
      return run(async (c) => (await c.db(database).collection(name).updateMany(filter, update, { maxTimeMS: timeoutMs })).matchedCount);
    },

    removeMany: ({ database, name }, keys) => {
      const filter = identifiers(keys);
      return run((c) => discard(c.db(database), name, filter, (filter._id as { $in: unknown[] }).$in, { maxTimeMS: timeoutMs }));
    },

    aggregate: async ({ database, name }, text, { limit, signal, preview }, user) => {
      let stages: unknown;
      try {
        stages = parse(text);
      } catch (err) {
        throw new DataError('invalid_query', (err as Error).message);
      }
      if (!Array.isArray(stages) || stages.some((s) => !s || typeof s !== 'object' || Object.keys(s as object).length !== 1)) {
        throw new DataError('invalid_query', 'pipeline');
      }
      let pipeline = stages as Document[];
      if (preview) {
        // `$out` et `$merge` ne s'exécutent jamais en aperçu ; imbriqués, ils sont refusés.
        pipeline = pipeline.filter((s) => !WRITE_STAGES.includes(Object.keys(s)[0]!));
        assertSafe(pipeline, { ...user, write: false });
        pipeline = [...pipeline, { $limit: limit }];
      } else {
        assertSafe(pipeline, user);
      }
      // Client à part : l'annulation le ferme.
      return interruptible((c) =>
        cancellable(signal, () => c.close(true), async () => {
          const documents: string[] = [];
          let truncated = false;
          for await (const doc of c.db(database).collection(name).aggregate(pipeline, options)) {
            if (documents.length === limit) {
              truncated = true;
              break;
            }
            documents.push(shorten(doc).text);
          }
          return { documents, truncated };
        }),
      );
    },

    countMatching: ({ database, name }, text, user) =>
      run(async (c) => {
        const collection = c.db(database).collection(name);
        const filter = parseFilter(text, user);
        if (!Object.keys(filter).length) {
          // Lu dans les métadonnées, sans parcourir la collection ; refusé sur une vue.
          try {
            return await collection.estimatedDocumentCount({ maxTimeMS: timeoutMs });
          } catch {
            /* comptage ordinaire */
          }
        }
        return collection.countDocuments(filter, { maxTimeMS: timeoutMs });
      }),

    page: ({ database, name }, query, max, user) =>
      run(async (c) => {
        const filter = parseFilter(query.filter, user);
        const docs = await c.db(database).collection(name).find(filter, options).sort(order(query.sort)).limit(max + 1).toArray();
        return toPage(docs, max);
      }),
  };
}

const SCHEMA_TYPES: Record<string, string> = {
  Int32: 'int', Double: 'double', Long: 'long', Decimal128: 'decimal', ObjectId: 'objectId', Binary: 'binData', boolean: 'bool', BSONRegExp: 'regex', Timestamp: 'timestamp',
};
/** Nom du type tel que `$jsonSchema` l'attend. */
const schemaType = (value: unknown): string => {
  const type = bsonType(value);
  return SCHEMA_TYPES[type] ?? type;
};

/** Comme `bsonType`, les valeurs lues sans conversion portant leur type BSON. */
const typeName = (value: unknown): string => {
  const type = bsonType(value);
  return type === 'Int32' || type === 'Double' ? 'number' : type;
};
