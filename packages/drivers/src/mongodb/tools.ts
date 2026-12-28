import type { Document, Filter } from 'mongodb';
import {
  BULK_BATCH, IMPORT_ERRORS_MAX, suggestIndex, type BulkChange, type MongoExplain, type MongoImportReport,
} from '@ologicdb/shared/model';
import { DataError, type ConnectionConfig, type DocumentAccess, type DocumentUser, type Selection } from '../types';
import { toDocument } from './admin';
import { connect, dedicated, type Run } from './client';
import { parse, stringify } from './ejson';
import { removeChunks } from './gridfs';
import { fieldPath, identifiers, order, parseFilter } from './tree';

const SAMPLES = 5;

/** Documents désignés : par leurs clés (la sélection) ou par un filtre. */
function selected({ filter, keys }: Selection, user: DocumentUser): Document {
  return keys ? identifiers(keys) : parseFilter(filter ?? '', user);
}

function valueOf(change: BulkChange): unknown {
  try {
    return parse(change.value ?? '');
  } catch (err) {
    throw new DataError('invalid_document', (err as Error).message);
  }
}

/** Condition ajoutée au filtre et mise à jour à appliquer pour une modification en lot. */
export function bulkPlan(change: BulkChange): { condition: Document; update: Document | Document[] } {
  const field = fieldPath(change.field);
  const exists = { [field]: { $exists: true } };
  const text = (operator: Document) => ({ condition: { [field]: { $type: 'string' } }, update: [{ $set: { [field]: operator } }] });
  switch (change.op) {
    case 'set':
      return { condition: {}, update: { $set: { [field]: valueOf(change) } } };
    case 'default':
      return { condition: { [field]: { $exists: false } }, update: { $set: { [field]: valueOf(change) } } };
    case 'unset':
      return { condition: exists, update: { $unset: { [field]: '' } } };
    case 'rename':
      return { condition: exists, update: { $rename: { [field]: fieldPath(change.to ?? '') } } };
    case 'copy':
      return { condition: exists, update: [{ $set: { [fieldPath(change.to ?? '')]: `$${field}` } }] };
    case 'convert': {
      if (!change.type) throw new DataError('invalid_document', 'type');
      // Une valeur inconvertible reste telle quelle.
      return { condition: exists, update: [{ $set: { [field]: { $convert: { input: `$${field}`, to: change.type, onError: `$${field}`, onNull: `$${field}` } } } }] };
    }
    case 'inc': {
      const value = valueOf(change);
      return { condition: {}, update: { $inc: { [field]: value } } };
    }
    case 'now':
      return { condition: {}, update: { $currentDate: { [field]: true } } };
    case 'lower':
      return text({ $toLower: `$${field}` });
    case 'upper':
      return text({ $toUpper: `$${field}` });
    case 'trim':
      return text({ $trim: { input: `$${field}` } });
    case 'push':
      return { condition: {}, update: { $push: { [field]: valueOf(change) } } };
    case 'pull':
      return { condition: exists, update: { $pull: { [field]: valueOf(change) } } };
  }
}

const both = (a: Document, b: Document): Filter<Document> => (!Object.keys(a).length ? b : !Object.keys(b).length ? a : { $and: [a, b] });

/** Étapes d'un plan d'exécution, qu'il soit classique ou du moteur SBE. */
function walkPlan(node: Document | undefined, stages: string[], indexes: Set<string>): void {
  if (!node) return;
  if (node.queryPlan) return walkPlan(node.queryPlan as Document, stages, indexes);
  if (node.stage) stages.push(String(node.stage));
  if (node.indexName) indexes.add(String(node.indexName));
  walkPlan(node.inputStage as Document | undefined, stages, indexes);
  for (const child of (node.inputStages ?? []) as Document[]) walkPlan(child, stages, indexes);
  // Cluster shardé : un plan par shard.
  for (const shard of (node.shards ?? []) as Document[]) walkPlan(shard.winningPlan as Document, stages, indexes);
}

type Tools = Pick<DocumentAccess, 'stream' | 'affected' | 'batch' | 'load' | 'explain'>;

export function mongoTools(run: Run, config: ConnectionConfig, timeoutMs: number): Tools {
  const read = { promoteValues: false };

  return {
    async *stream({ database, name }, query, user) {
      const filter = parseFilter(query.filter, user);
      const sort = order(query.sort);
      // Son propre client : la lecture dure aussi longtemps que le téléchargement.
      const client = await connect(config);
      try {
        const cursor = client.db(database).collection(name).find(filter, { ...read, allowDiskUse: true }).sort(sort);
        for await (const doc of cursor) yield stringify(doc, 0);
      } finally {
        await client.close().catch(() => {});
      }
    },

    affected: async ({ database, name }, selection, change, user) => {
      const condition = change ? bulkPlan(change).condition : {};
      const filter = both(selected(selection, user), condition);
      return run(async (c) => {
        const collection = c.db(database).collection(name);
        const samples = await collection.find(filter, { ...read, maxTimeMS: timeoutMs }).limit(SAMPLES).toArray();
        return { count: await collection.countDocuments(filter, { maxTimeMS: timeoutMs }), samples: samples.map((d) => stringify(d)) };
      });
    },

    batch: async ({ database, name }, selection, change, user, { signal, progress }) => {
      const plan = change ? bulkPlan(change) : null;
      const filter = both(selected(selection, user), plan?.condition ?? {});
      return dedicated(config)(async (c) => {
        const collection = c.db(database).collection(name);
        // Parcouru par l'index _id : un document modifié ne repasse pas.
        const cursor = collection.find(filter, { ...read, projection: { _id: 1 } }).hint({ _id: 1 });
        let done = 0;
        let ids: unknown[] = [];
        const apply = async () => {
          if (!ids.length || signal.aborted) return;
          // Le filtre est répété : un document qui n'y répond plus est laissé.
          const target = both({ _id: { $in: ids } }, filter as Document);
          if (plan) done += (await collection.updateMany(target, plan.update)).matchedCount;
          else {
            done += (await collection.deleteMany(target)).deletedCount;
            await removeChunks(c.db(database), name, ids);
          }
          ids = [];
          progress(done);
        };
        for await (const doc of cursor) {
          if (signal.aborted) break;
          ids.push(doc._id);
          if (ids.length === BULK_BATCH) await apply();
        }
        await apply();
        return done;
      });
    },

    load: ({ database, name }, rows, { stopOnError }) =>
      run(async (c) => {
        const report: MongoImportReport = { inserted: 0, failed: 0, errors: [] };
        const fail = (line: number, message: string) => {
          report.failed++;
          if (report.errors.length < IMPORT_ERRORS_MAX) report.errors.push({ line, message });
        };
        const collection = c.db(database).collection(name);
        let pending: { line: number; doc: Document }[] = [];
        /** Faux : il faut s'arrêter. */
        const flush = async () => {
          const batch = pending;
          pending = [];
          if (!batch.length) return true;
          try {
            report.inserted += (await collection.insertMany(batch.map((b) => b.doc), { ordered: stopOnError })).insertedCount;
            return true;
          } catch (err) {
            const e = err as Error & { result?: { insertedCount?: number }; writeErrors?: { index: number; errmsg?: string } | { index: number; errmsg?: string }[] };
            if (!e.writeErrors) throw err;
            report.inserted += e.result?.insertedCount ?? 0;
            for (const w of [e.writeErrors].flat()) fail(batch[w.index]!.line, w.errmsg ?? e.message);
            return !stopOnError;
          }
        };
        for (const [i, row] of rows.entries()) {
          let doc: Document;
          try {
            doc = toDocument(row, i);
          } catch (err) {
            if (stopOnError) {
              if (await flush()) fail(i + 1, (err as DataError).detail ?? 'invalid');
              return report;
            }
            fail(i + 1, (err as DataError).detail ?? 'invalid');
            continue;
          }
          pending.push({ line: i + 1, doc });
          if (pending.length === 1000 && !(await flush())) return report;
        }
        await flush();
        return report;
      }),

    explain: async ({ database, name }, query, user) => {
      const filter = parseFilter(query.filter, user);
      const sort = Object.fromEntries(query.sort.map((s) => [s.field, s.dir === 'asc' ? 1 : -1] as const));
      if (query.sort.length) order(query.sort);
      return run(async (c): Promise<MongoExplain> => {
        const collection = c.db(database).collection(name);
        const result = (await collection.find(filter, { maxTimeMS: timeoutMs }).sort(sort).explain('executionStats')) as Document;
        const stages: string[] = [];
        const indexes = new Set<string>();
        walkPlan((result.queryPlanner as Document | undefined)?.winningPlan as Document | undefined, stages, indexes);
        const stats = (result.executionStats ?? {}) as Document;
        const returned = Number(stats.nReturned ?? 0);
        const docsExamined = Number(stats.totalDocsExamined ?? 0);
        const collectionScan = stages.includes('COLLSCAN');
        const sortInMemory = stages.includes('SORT');
        let suggestion: MongoExplain['suggestion'] = null;
        // Rien à proposer quand la requête lit déjà à peu près ce qu'elle rend.
        if (sortInMemory || (collectionScan && Object.keys(filter).length) || docsExamined > 10 * Math.max(returned, 1)) {
          const keys = suggestIndex(JSON.parse(stringify(filter)), query.sort);
          const existing = keys.length ? await collection.indexes().catch(() => []) : [];
          if (keys.length && !existing.some((i) => JSON.stringify(Object.entries(i.key)) === JSON.stringify(keys))) suggestion = keys;
        }
        return {
          stages, indexes: [...indexes], collectionScan, sortInMemory, returned, docsExamined,
          keysExamined: Number(stats.totalKeysExamined ?? 0), millis: Number(stats.executionTimeMillis ?? 0),
          suggestion, plan: stringify(result.queryPlanner ?? result),
        };
      });
    },
  };
}
