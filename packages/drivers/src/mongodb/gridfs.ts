import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { GridFSBucket, ObjectId, type Db, type Document } from 'mongodb';
import type { Values } from '@ologicdb/shared';
import type { MongoFile } from '@ologicdb/shared/model';
import { DataError, NotFoundError, type ConnectionConfig, type DocumentAccess, type ObjectRef } from '../types';
import { connect, type Run } from './client';
import { idKey, parseKey } from './data';
import { parseDocument, stringify } from './ejson';

/** Des morceaux sans fichier plus récents que cela peuvent appartenir à un envoi en cours. */
const ORPHAN_AGE_MS = 60 * 60_000;
const BATCH = 1000;

const idOf = (key: Values) => (parseKey(key)._id as { $eq: ObjectId }).$eq;

/** Supprimer un document de `X.files` supprime aussi ses morceaux de `X.chunks`. */
export async function removeChunks(db: Db, name: string, ids: unknown[]): Promise<void> {
  if (!name.endsWith('.files') || !ids.length) return;
  // Un fichier resté en place (modifié entre-temps) garde son contenu.
  const kept = await db.collection(name).find({ _id: { $in: ids as ObjectId[] } }, { projection: { _id: 1 }, promoteValues: false }).toArray();
  await db.collection(`${name.slice(0, -6)}.chunks`).deleteMany({ files_id: { $in: ids, $nin: kept.map((file) => file._id) } });
}

type Gridfs = Pick<DocumentAccess, 'files' | 'upload' | 'download' | 'updateFile' | 'removeFiles' | 'orphans'>;

/** `ref.name` est le nom du bucket. */
export function mongoGridfs(run: Run, config: ConnectionConfig, timeoutMs: number): Gridfs {
  const files = ({ database, name }: ObjectRef, db: (n: string) => Db) => db(database).collection(`${name}.files`);

  return {
    files: (ref, { search, sort, dir, offset, limit }) =>
      run(async (c) => {
        const collection = files(ref, (n) => c.db(n));
        const filter = search ? { filename: { $regex: search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } } : {};
        const docs = await collection.find(filter, { promoteValues: false, maxTimeMS: timeoutMs, allowDiskUse: true })
          .sort({ [sort]: dir === 'asc' ? 1 : -1, _id: 1 }).skip(offset).limit(limit).toArray();
        return {
          total: await collection.countDocuments(filter, { maxTimeMS: timeoutMs }),
          files: docs.map((d): MongoFile => ({
            key: idKey(d._id),
            id: stringify(d._id, 0),
            filename: String(d.filename ?? ''),
            length: Number(d.length),
            chunkSize: Number(d.chunkSize),
            uploadDate: (d.uploadDate as Date | undefined)?.toISOString() ?? '',
            metadata: d.metadata === undefined ? '' : stringify(d.metadata),
          })),
        };
      }),

    upload: async ({ database, name }, filename, source: Readable) => {
      // Son propre client : l'envoi dure aussi longtemps que le réseau.
      const client = await connect(config);
      try {
        await pipeline(source, new GridFSBucket(client.db(database), { bucketName: name }).openUploadStream(filename));
      } finally {
        await client.close().catch(() => {});
      }
    },

    download: async ({ database, name }, key) => {
      const id = idOf(key);
      const client = await connect(config);
      const close = () => void client.close().catch(() => {});
      try {
        const db = client.db(database);
        const file = await db.collection(`${name}.files`).findOne({ _id: id });
        if (!file) throw new NotFoundError(name);
        const stream = new GridFSBucket(db, { bucketName: name }).openDownloadStream(id);
        stream.once('close', close).once('error', close).once('end', close);
        return { filename: String(file.filename ?? 'file'), length: Number(file.length), stream };
      } catch (err) {
        close();
        throw err;
      }
    },

    updateFile: async (ref, key, { filename, metadata }) => {
      const set: Document = {};
      const unset: Document = {};
      if (filename !== undefined) set.filename = filename;
      if (metadata !== undefined) {
        if (metadata.trim()) set.metadata = parseDocument(metadata);
        else unset.metadata = '';
      }
      const update = { ...(Object.keys(set).length ? { $set: set } : {}), ...(Object.keys(unset).length ? { $unset: unset } : {}) };
      if (!Object.keys(update).length) throw new DataError('invalid_document');
      const filter = parseKey(key);
      await run(async (c) => {
        const result = await files(ref, (n) => c.db(n)).updateOne(filter, update, { maxTimeMS: timeoutMs });
        if (!result.matchedCount) throw new DataError('row_not_found');
      });
    },

    removeFiles: async (ref, keys) => {
      const ids = keys.map(idOf);
      return run(async (c) => {
        // Le fichier d'abord : interrompue, la suppression ne laisse que des morceaux orphelins.
        const result = await files(ref, (n) => c.db(n)).deleteMany({ _id: { $in: ids } });
        await removeChunks(c.db(ref.database), `${ref.name}.files`, ids);
        return result.deletedCount;
      });
    },

    orphans: ({ database, name }, remove) =>
      run(async (c) => {
        const limit = ObjectId.createFromTime(Math.floor((Date.now() - ORPHAN_AGE_MS) / 1000));
        const chunks = c.db(database).collection(`${name}.chunks`);
        const found = chunks.aggregate([
          { $group: { _id: '$files_id', chunks: { $sum: 1 }, latest: { $max: '$_id' } } },
          // Tout récent : peut-être un envoi en cours.
          { $match: { latest: { $lt: limit } } },
          { $lookup: { from: `${name}.files`, localField: '_id', foreignField: '_id', as: 'file' } },
          { $match: { file: { $size: 0 } } },
        ], { allowDiskUse: true });
        let count = 0;
        let ids: unknown[] = [];
        const flush = async () => {
          if (remove && ids.length) await chunks.deleteMany({ files_id: { $in: ids } });
          ids = [];
        };
        for await (const group of found) {
          count += Number(group.chunks);
          ids.push(group._id);
          if (ids.length === BATCH) await flush();
        }
        await flush();
        return { count };
      }),
  };
}
