import { isDeepStrictEqual } from 'node:util';
import { BSON, EJSON } from 'bson';
import type { Document, MongoClient } from 'mongodb';
import type { Filter, Values } from '@ologicdb/shared';
import { inferColumns } from './mongodb';
import { DataError, type DataAccess } from './types';

type Run = <T>(fn: (client: MongoClient) => Promise<T>) => Promise<T>;

/** Conserve les types BSON d'origine (Int32, Double, Long…) au lieu de les convertir en nombres JavaScript. */
const KEEP_TYPES = { promoteValues: false };

export const relaxed = (value: unknown) => EJSON.stringify(value, undefined, 2, { relaxed: true });

/** Valeur saisie dans un filtre : JSON étendu si possible, ObjectId pour _id, sinon texte. */
export function parseValue(column: string, text: string): unknown {
  if (/(^|\.)_id$/.test(column) && /^[0-9a-f]{24}$/i.test(text)) return new BSON.ObjectId(text);
  try {
    return EJSON.parse(text);
  } catch {
    return text;
  }
}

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

function parseDocument(text: string | undefined): Document {
  let doc: unknown;
  try {
    doc = EJSON.parse(text ?? '', { relaxed: false });
  } catch (err) {
    throw new DataError('invalid_document', (err as Error).message);
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc) || '_bsontype' in doc) throw new DataError('invalid_document');
  return doc as Document;
}

const isPlain = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !('_bsontype' in v) && !(v instanceof Date) && !(v instanceof RegExp);

/**
 * Le JSON affiché ne distingue pas 1 (entier) de 1.0 (réel) : ce qui n'a pas été modifié garde
 * la valeur, et donc le type, d'origine.
 */
export function preserveTypes(original: unknown, edited: unknown): unknown {
  if (original !== undefined && isDeepStrictEqual(relaxed(original), relaxed(edited))) return original;
  if (Array.isArray(original) && Array.isArray(edited)) return edited.map((v, i) => preserveTypes(original[i], v));
  if (isPlain(original) && isPlain(edited) && !Array.isArray(edited)) {
    return Object.fromEntries(Object.entries(edited).map(([k, v]) => [k, preserveTypes(original[k], v)]));
  }
  return edited;
}

const idKey = (id: unknown): Values => ({ _id: EJSON.stringify({ v: id }, { relaxed: false }) });

function parseKey(key: Values): Document {
  if (typeof key._id !== 'string' || Object.keys(key).length !== 1) throw new DataError('not_editable');
  return { _id: { $eq: (EJSON.parse(key._id, { relaxed: false }) as Document).v } };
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
        const page = docs.slice(0, limit);
        // Passage par le JSON relâché : les valeurs de la grille sont celles qu'on lira dans l'éditeur.
        const plain = page.map((d) => JSON.parse(relaxed(d)) as Record<string, unknown>);
        const names = inferColumns(page);
        const columns = names.map((col) => ({ name: col.name, type: col.type, readOnly: col.name === '_id' }));
        const documents = page.map(relaxed);
        return {
          columns,
          rows: plain.map((doc) =>
            columns.map((col) => {
              const v = doc[col.name];
              if (v === undefined || v === null) return null;
              return typeof v === 'object' ? JSON.stringify(v) : (v as string | number | boolean);
            }),
          ),
          rowKeys: page.map((d) => (d._id === undefined ? null : idKey(d._id))),
          hasMore: docs.length > limit,
          documents,
        };
      }),

    count: ({ database, name }, filters) =>
      run((c) => c.db(database).collection(name).countDocuments(toMongoFilter(filters), options)),

    insert: ({ database, name }, { document }) =>
      run(async (c) => {
        await c.db(database).collection(name).insertOne(parseDocument(document), options);
      }),

    update: ({ database, name }, { key, original, document }) =>
      run(async (c) => {
        const collection = c.db(database).collection(name);
        const filter = parseKey(key);
        const current = await collection.findOne(filter, { ...options, ...KEEP_TYPES });
        if (!current) throw new DataError('row_not_found');
        // Quelqu'un d'autre a modifié le document depuis sa lecture.
        if (original !== undefined && relaxed(current) !== original) throw new DataError('conflict');
        const next = parseDocument(document);
        if (next._id !== undefined && relaxed({ v: next._id }) !== relaxed({ v: current._id })) throw new DataError('not_editable', '_id');
        const { _id, ...replacement } = preserveTypes(current, { _id: current._id, ...next }) as Document;
        const result = await collection.replaceOne(filter, replacement, options);
        if (result.matchedCount !== 1) throw new DataError('row_not_found');
      }),

    remove: ({ database, name }, key) =>
      run(async (c) => {
        const result = await c.db(database).collection(name).deleteOne(parseKey(key), options);
        if (result.deletedCount !== 1) throw new DataError('row_not_found');
      }),
  };
}
