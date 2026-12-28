import { BSON, ObjectId, type Db, type Document } from 'mongodb';
import { isSystemCollection, type Values } from '@ologicdb/shared/model';
import type { MongoTrash } from '@ologicdb/shared';
import { DataError, type DocumentAccess, type ObjectRef } from '../types';
import type { Run } from './client';
import { idKey, parseKey } from './data';
import { stringify } from './ejson';
import { removeChunks } from './gridfs';

export const TRASH_CONFIG = '_trash_config';
export const trashName = (name: string) => `_trash_${name}`;
/** Copie fidèle : chaque valeur garde son type BSON. */
const KEEP = { promoteValues: false, bsonRegExp: true };
const CHUNK = 200;
const PARALLEL = 20;
const RETENTION_INDEX = 'trash_retention';

/**
 * Ni les collections système, ni GridFS (les morceaux ne seraient pas conservés).
 * `config` est exclue : sa corbeille porterait le nom de la configuration.
 */
export const canTrash = (name: string) => !isSystemCollection(name) && name !== 'config' && !/\.(files|chunks)$/.test(name);

const settings = (db: Db) => db.collection<{ _id: string; days: number }>(TRASH_CONFIG);

/** Rétention en jours (0 : illimitée), ou null sans corbeille. */
export async function trashDays(db: Db, name: string): Promise<number | null> {
  if (!canTrash(name)) return null;
  const config = await settings(db).findOne({ _id: name });
  return config ? Number(config.days) : null;
}

/**
 * Supprime les documents répondant au filtre, en passant par la corbeille si elle est activée.
 * La copie précède toujours la suppression : interrompue, elle laisse un doublon, jamais une perte.
 */
export async function discard(db: Db, name: string, filter: Document, ids: unknown[], options: { maxTimeMS?: number } = {}): Promise<number> {
  const collection = db.collection(name);
  if ((await trashDays(db, name)) === null) {
    const { deletedCount } = await collection.deleteMany(filter, options);
    if (deletedCount) await removeChunks(db, name, ids);
    return deletedCount;
  }
  const trash = db.collection(trashName(name));
  let deleted = 0;
  let found: Document[] = [];
  const move = async () => {
    if (!found.length) return;
    const copies = found.map((document) => ({ _id: new ObjectId(), deletedAt: new Date(), document }));
    found = [];
    await trash.insertMany(copies);
    for (let i = 0; i < copies.length; i += PARALLEL) {
      await Promise.all(copies.slice(i, i + PARALLEL).map(async ({ _id, document }) => {
        const one = { _id: { $eq: document._id as ObjectId } };
        const removed = await collection.findOneAndDelete({ $and: [filter, one] }, { ...options, ...KEEP });
        if (!removed) {
          // Modifié entre-temps et laissé en place : sa copie n'a pas lieu d'être.
          if (await collection.findOne(one, { projection: { _id: 1 } })) await trash.deleteOne({ _id });
          return;
        }
        deleted++;
        // Modifié entre la copie et la suppression : c'est la dernière version qui est gardée.
        if (!Buffer.from(BSON.serialize(removed)).equals(Buffer.from(BSON.serialize(document)))) {
          await trash.updateOne({ _id }, { $set: { document: removed } });
        }
      }));
    }
  };
  for await (const document of collection.find(filter, { ...options, ...KEEP })) {
    found.push(document);
    if (found.length === CHUNK) await move();
  }
  await move();
  return deleted;
}

/** La corbeille suit sa collection renommée. */
export async function renameTrash(db: Db, from: string, to: string): Promise<void> {
  if (!canTrash(from) || !canTrash(to)) return;
  const exists = async (name: string) => (await db.listCollections({ name }, { nameOnly: true }).toArray()).length > 0;
  // Celle d'une ancienne collection du même nom n'est jamais écrasée.
  if ((await exists(trashName(from))) && !(await exists(trashName(to)))) await db.renameCollection(trashName(from), trashName(to));
  const config = await settings(db).findOne({ _id: from });
  if (!config) return;
  await settings(db).replaceOne({ _id: to }, { days: config.days }, { upsert: true });
  await settings(db).deleteOne({ _id: from });
}

const idOf = (key: Values) => (parseKey(key)._id as { $eq: ObjectId }).$eq;

type Trash = Pick<DocumentAccess, 'trash' | 'configureTrash' | 'restoreTrash' | 'purgeTrash'>;

export function mongoTrash(run: Run, timeoutMs: number): Trash {
  const options = { maxTimeMS: timeoutMs };

  /** Seules les collections ordinaires : ni vues, ni séries temporelles. */
  async function eligible(db: Db, name: string): Promise<boolean> {
    if (!canTrash(name)) return false;
    const [info] = await db.listCollections({ name }, { nameOnly: true }).toArray();
    return !info || info.type === 'collection';
  }

  return {
    trash: ({ database, name }: ObjectRef, { offset, limit }) =>
      run(async (c): Promise<MongoTrash> => {
        const db = c.db(database);
        if (!(await eligible(db, name))) return { eligible: false, days: null, total: 0, entries: [] };
        const trash = db.collection(trashName(name));
        const docs = await trash
          .find({}, { ...options, ...KEEP, allowDiskUse: true })
          .sort({ deletedAt: -1, _id: -1 }).skip(offset).limit(limit).toArray();
        return {
          eligible: true,
          days: await trashDays(db, name),
          total: await trash.countDocuments({}, options),
          entries: docs.map((d) => ({
            key: idKey(d._id),
            deletedAt: (d.deletedAt as Date | undefined)?.toISOString() ?? '',
            document: stringify(d.document),
          })),
        };
      }),

    configureTrash: ({ database, name }, days) =>
      run(async (c) => {
        const db = c.db(database);
        // Désactivée, la corbeille garde son contenu et sa rétention.
        if (days === null) {
          await settings(db).deleteOne({ _id: name });
          return;
        }
        if (!(await eligible(db, name))) throw new DataError('unsupported_operation', name);
        const trash = db.collection(trashName(name));
        await trash.dropIndex(RETENTION_INDEX).catch((err: { code?: number }) => {
          // Pas encore de collection, ou pas d'index.
          if (err.code !== 26 && err.code !== 27) throw err;
        });
        if (days) await trash.createIndex({ deletedAt: 1 }, { name: RETENTION_INDEX, expireAfterSeconds: days * 86_400 });
        await settings(db).replaceOne({ _id: name }, { days }, { upsert: true });
      }),

    restoreTrash: ({ database, name }, keys) =>
      run(async (c) => {
        if (!canTrash(name)) throw new DataError('unsupported_operation', name);
        const db = c.db(database);
        const trash = db.collection(trashName(name));
        const collection = db.collection(name);
        const result = { restored: 0, skipped: 0 };
        for (const key of keys) {
          const entry = await trash.findOne({ _id: idOf(key) }, { ...options, ...KEEP });
          if (!entry) continue;
          const document = entry.document as Document;
          // Un `_id` repris entre-temps n'est jamais écrasé.
          if (await collection.findOne({ _id: { $eq: document._id as ObjectId } }, { ...options, projection: { _id: 1 } })) {
            result.skipped++;
            continue;
          }
          try {
            await collection.insertOne(document);
          } catch (err) {
            // Index unique ou règle de validation : le document reste dans la corbeille.
            if (![11000, 121].includes((err as { code?: number }).code ?? 0)) throw err;
            result.skipped++;
            continue;
          }
          await trash.deleteOne({ _id: entry._id });
          result.restored++;
        }
        return result;
      }),

    purgeTrash: ({ database, name }, keys) =>
      run(async (c) => {
        if (!canTrash(name)) throw new DataError('unsupported_operation', name);
        const filter = keys ? { _id: { $in: keys.map(idOf) } } : {};
        return (await c.db(database).collection(trashName(name)).deleteMany(filter)).deletedCount;
      }),
  };
}
