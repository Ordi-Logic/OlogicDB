import { isDeepStrictEqual } from 'node:util';
import { EJSON } from 'bson';
import type { Collection, Document, MongoClient } from 'mongodb';
import type { Filter, Values } from '@ologicdb/shared';
import { DataError, type DataAccess, type RawPage } from '../types';
import type { Run } from './client';
import { removeChunks } from './gridfs';
import { cellValue, parseDocument, parseValue, stringify } from './ejson';
import { inferColumns } from './index';

/** Conserve les types BSON d'origine (Int32, Double, Long…) au lieu de les convertir en nombres JavaScript. */
const KEEP_TYPES = { promoteValues: false };

/** Seuls ces opérateurs sont produits : aucun texte saisi ne devient un opérateur ($where…). */
export function toMongoFilter(filters: Filter[]): Document {
  const clauses = filters.map(({ column, op, value = '' }): Document => {
    if (column.startsWith('$')) throw new DataError('invalid_column', column);
    if (op === 'isNull') return { [column]: null };
    if (op === 'notNull') return { [column]: { $ne: null } };
    if (op === 'contains' || op === 'startsWith') {
      const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return { [column]: { $regex: op === 'startsWith' ? `^${escaped}` : escaped, $options: 'i' } };
    }
    const parsed = parseValue(column, value);
    // $eq : un objet saisi comme {"$gt":0} reste une valeur.
    return { [column]: { [{ eq: '$eq', neq: '$ne', lt: '$lt', lte: '$lte', gt: '$gt', gte: '$gte' }[op]]: parsed } };
  });
  return clauses.length ? { $and: clauses } : {};
}

const isPlain = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !('_bsontype' in v) && !(v instanceof Date) && !(v instanceof RegExp);

/** Ce qui n'a pas été modifié garde la valeur, et donc le type, d'origine. */
export function preserveTypes(original: unknown, edited: unknown): unknown {
  if (original !== undefined && isDeepStrictEqual(stringify(original), stringify(edited))) return original;
  if (Array.isArray(original) && Array.isArray(edited)) return edited.map((v, i) => preserveTypes(original[i], v));
  if (isPlain(original) && isPlain(edited) && !Array.isArray(edited)) {
    return Object.fromEntries(Object.entries(edited).map(([k, v]) => [k, preserveTypes(original[k], v)]));
  }
  return edited;
}

export const idKey = (id: unknown): { _id: string } => ({ _id: EJSON.stringify({ v: id }, { relaxed: false }) });

export function parseKey(key: Values): Document {
  if (typeof key._id !== 'string' || Object.keys(key).length !== 1) throw new DataError('not_editable');
  return { _id: { $eq: (EJSON.parse(key._id, { relaxed: false }) as Document).v } };
}

export function toPage(docs: Document[], limit: number): RawPage {
  const page = docs.slice(0, limit);
  // Les valeurs de la grille sont celles qu'on lira dans l'éditeur.
  const plain = page.map((d) => JSON.parse(stringify(d)) as Record<string, unknown>);
  const columns = inferColumns(page).map((col) => ({ name: col.name, type: col.type, readOnly: col.name === '_id' }));
  return {
    columns,
    rows: plain.map((doc) => columns.map((col) => cellValue(doc[col.name]))),
    rowKeys: page.map((d) => (d._id === undefined ? null : idKey(d._id))),
    hasMore: docs.length > limit,
    documents: page.map((d) => stringify(d)),
  };
}

/**
 * `_id` ne se modifie pas : l'ancien document est supprimé puis le nouveau inséré, dans une
 * transaction quand le serveur en propose, sinon avec remise en place en cas d'échec.
 */
async function recreate(client: MongoClient, collection: Collection, filter: Document, current: Document, next: Document): Promise<void> {
  const hello = await client.db('admin').command({ hello: 1 });
  if (hello.setName || hello.msg === 'isdbgrid') {
    await client.withSession((session) =>
      session.withTransaction(async () => {
        const removed = await collection.deleteOne(filter, { session });
        if (removed.deletedCount !== 1) throw new DataError('row_not_found');
        await collection.insertOne({ ...next }, { session });
      }),
    );
    return;
  }
  const removed = await collection.deleteOne(filter);
  if (removed.deletedCount !== 1) throw new DataError('row_not_found');
  try {
    await collection.insertOne({ ...next });
  } catch (err) {
    try {
      await collection.insertOne({ ...current });
    } catch {
      // Le document ne doit pas se perdre : il est rendu à l'utilisateur.
      throw new Error(`${(err as Error).message} — ${stringify(current, undefined)}`);
    }
    throw err;
  }
}

export function mongoData(run: Run, timeoutMs: number): DataAccess {
  const options = { maxTimeMS: timeoutMs };

  return {
    browse: ({ database, name }, { filters, sort, limit, offset }) =>
      run(async (c) => {
        const order = Object.fromEntries(sort.map((s) => [s.column, s.dir === 'asc' ? 1 : -1] as const));
        const docs = await c
          .db(database)
          .collection(name)
          .find(toMongoFilter(filters), { ...options, ...KEEP_TYPES })
          .sort({ ...order, ...(order._id ? {} : { _id: 1 }) })
          .skip(offset)
          .limit(limit + 1)
          .toArray();
        return toPage(docs, limit);
      }),

    count: ({ database, name }, filters) =>
      run((c) => c.db(database).collection(name).countDocuments(toMongoFilter(filters), options)),

    insert: ({ database, name }, { document }) =>
      run(async (c) => {
        await c.db(database).collection(name).insertOne(parseDocument(document), options);
      }),

    update: ({ database, name }, { key, original, document, changeId }) =>
      run(async (c) => {
        const collection = c.db(database).collection(name);
        const filter = parseKey(key);
        const current = await collection.findOne(filter, { ...options, ...KEEP_TYPES });
        if (!current) throw new DataError('row_not_found');
        // Quelqu'un d'autre a modifié le document depuis sa lecture.
        if (original !== undefined && stringify(current) !== original) throw new DataError('conflict');
        const next = parseDocument(document);
        if (next._id !== undefined && stringify({ v: next._id }) !== stringify({ v: current._id })) {
          if (!changeId) throw new DataError('not_editable', '_id');
          await recreate(c, collection, filter, current, preserveTypes(current, next) as Document);
          return;
        }
        const { _id, ...replacement } = preserveTypes(current, { _id: current._id, ...next }) as Document;
        const result = await collection.replaceOne(filter, replacement, options);
        if (result.matchedCount !== 1) throw new DataError('row_not_found');
      }),

    remove: ({ database, name }, key) =>
      run(async (c) => {
        const filter = parseKey(key);
        const result = await c.db(database).collection(name).deleteOne(filter, options);
        if (result.deletedCount !== 1) throw new DataError('row_not_found');
        await removeChunks(c.db(database), name, [(filter._id as { $eq: unknown }).$eq]);
      }),
  };
}
