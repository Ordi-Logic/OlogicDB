import type { Document, MongoClient } from 'mongodb';
import type { BuilderSpec, ColumnRef, TableColumns } from '@ologicdb/shared';
import { cancellable } from '../run';
import { DataError, type QueryAccess, type RawSet, type RunOptions } from '../types';
import type { Run } from './client';
import { toMongoFilter } from './data';
import { cellValue, parse as parseJson, stringify } from './ejson';
import { assertSafe, assertSafeCommand, NO_RIGHTS } from './guard';
import { inferColumns } from './index';

const SAMPLED_COLLECTIONS = 50;
const FIELD_SAMPLE = 20;


/** Valeurs de grille à partir des documents, avec les colonnes dans l'ordre demandé. */
function toSet(docs: Document[], truncated: boolean, names?: string[], keys = names): RawSet {
  const plain = docs.map((d) => JSON.parse(stringify(d)) as Record<string, unknown>);
  const fields = keys ?? inferColumns(docs).map((c) => c.name);
  return {
    columns: names ?? fields,
    rows: plain.map((doc) => fields.map((field) => cellValue(doc[field]))),
    truncated,
  };
}

const isObject = (v: unknown): v is Document => !!v && typeof v === 'object' && !Array.isArray(v);

/** Requête saisie : du JSON uniquement, jamais de code évalué. */
function parse(text: string): Document {
  let query: unknown;
  try {
    query = parseJson(text);
  } catch (err) {
    throw new DataError('invalid_query', (err as Error).message);
  }
  if (!isObject(query)) throw new DataError('invalid_query');
  const { collection, find, aggregate, command } = query;
  const valid = isObject(command) || (typeof collection === 'string' && (Array.isArray(aggregate) || find === undefined || isObject(find)));
  if (!valid) throw new DataError('invalid_query');
  return query;
}

export function pipeline(spec: BuilderSpec): { stages: Document[]; names?: string[]; keys?: string[] } {
  const tables = [spec.from, ...spec.joins.map((j) => j.table)];
  function path({ table, column }: ColumnRef): string {
    if (!tables[table] || column.split('.').some((part) => !part || part.startsWith('$'))) throw new DataError('invalid_column', column);
    return table === 0 ? column : `j${table}.${column}`;
  }
  const filtersOn = (joined: boolean) =>
    spec.filters.filter((f) => f.table > 0 === joined).map((f) => ({ column: path(f), op: f.op, value: f.value }));

  const stages: Document[] = [];
  const early = filtersOn(false);
  if (early.length) stages.push({ $match: toMongoFilter(early) });
  spec.joins.forEach((join, i) => {
    const as = `j${i + 1}`;
    if (join.left.table > i) throw new DataError('invalid_query');
    stages.push(
      { $lookup: { from: join.table.name, localField: path(join.left), foreignField: join.right, as } },
      { $unwind: { path: `$${as}`, preserveNullAndEmptyArrays: join.type === 'left' } },
    );
  });
  const late = filtersOn(true);
  if (late.length) stages.push({ $match: toMongoFilter(late) });

  const label = (o: ColumnRef) => (tables.length > 1 ? `${tables[o.table]?.name}.${o.column}` : o.column);
  const names = spec.columns.map((o) => (o.aggregate ? `${o.aggregate}(${o.column === '*' ? '*' : label(o)})` : label(o)));
  const keys = spec.columns.map((_, i) => `o${i}`);

  if (spec.columns.some((o) => o.aggregate)) {
    const id: Document = {};
    const accumulators: Document = {};
    const project: Document = { _id: 0 };
    spec.columns.forEach((o, i) => {
      if (!o.aggregate) {
        id[`o${i}`] = `$${path(o)}`;
        project[`o${i}`] = `$_id.o${i}`;
        return;
      }
      if (o.aggregate === 'count') {
        accumulators[`o${i}`] =
          o.column === '*' ? { $sum: 1 } : { $sum: { $cond: [{ $eq: [{ $ifNull: [`$${path(o)}`, null] }, null] }, 0, 1] } };
      } else {
        accumulators[`o${i}`] = { [`$${o.aggregate}`]: `$${path(o)}` };
      }
      project[`o${i}`] = 1;
    });
    stages.push({ $group: { _id: id, ...accumulators } }, { $project: project });
  } else if (spec.columns.length) {
    stages.push({ $project: { _id: 0, ...Object.fromEntries(spec.columns.map((o, i) => [`o${i}`, `$${path(o)}`])) } });
  }

  if (spec.sort.length) {
    const sort = spec.sort.map((s) => {
      const key = spec.columns.length ? keys[s.output] : undefined;
      if (!key) throw new DataError('invalid_query');
      return [key, s.dir === 'asc' ? 1 : -1] as const;
    });
    stages.push({ $sort: Object.fromEntries(sort) });
  }
  stages.push({ $limit: spec.limit });
  return spec.columns.length ? { stages, names, keys } : { stages };
}

export function mongoQuery(run: Run, interruptible: Run, timeoutMs: number): QueryAccess {
  const options = { maxTimeMS: timeoutMs, promoteValues: false };

  async function execute(client: MongoClient, database: string, query: Document, maxRows: number): Promise<RawSet> {
    const db = client.db(database);
    if (query.command) {
      const result = await db.command(query.command as Document, options);
      const batch = (result.cursor as { firstBatch?: Document[] } | undefined)?.firstBatch;
      return batch ? toSet(batch.slice(0, maxRows), batch.length > maxRows) : toSet([result], false);
    }
    const collection = db.collection(query.collection as string);
    const cursor = Array.isArray(query.aggregate)
      ? collection.aggregate(query.aggregate as Document[], options)
      : collection.find((query.find ?? {}) as Document, {
          ...options,
          sort: query.sort as Document | undefined,
          projection: query.projection as Document | undefined,
          skip: query.skip === undefined ? undefined : Number(query.skip),
          limit: query.limit === undefined ? 0 : Number(query.limit),
        });
    const docs: Document[] = [];
    let truncated = false;
    for await (const doc of cursor) {
      if (docs.length === maxRows) {
        truncated = true;
        break;
      }
      docs.push(doc);
    }
    return toSet(docs, truncated);
  }

  const cancelled = <T>(client: MongoClient, { signal }: RunOptions, fn: () => Promise<T>) =>
    cancellable(signal, () => client.close(true), fn);

  return {
    runQuery: async (database, text, opts) => {
      const query = parse(text);
      const rights = opts.rights ?? NO_RIGHTS;
      if (query.command) assertSafeCommand(database, query.command as Record<string, unknown>, rights);
      else assertSafe(query, rights);
      return interruptible((c) => cancelled(c, opts, async () => [await execute(c, database, query, opts.maxRows)]));
    },

    build: async (database, spec, opts) => {
      const { stages, names, keys } = pipeline(spec);
      return interruptible((c) =>
        cancelled(c, opts, async () => {
          const docs = await c.db(database).collection(spec.from.name).aggregate(stages, options).toArray();
          const text = stringify({ collection: spec.from.name, aggregate: stages });
          return { text, set: toSet(docs, false, names, keys) };
        }),
      );
    },

    listColumns: (database, { sampleFields = false } = {}) =>
      run(async (c) => {
        const db = c.db(database);
        const list = await db.listCollections({}, { nameOnly: true, authorizedCollections: true }).toArray();
        const tables: TableColumns[] = list
          .filter((o) => !o.name.startsWith('system.'))
          .map((o) => ({ name: o.name, columns: [] }))
          .sort((a, b) => a.name.localeCompare(b.name));
        for (const table of sampleFields ? tables.slice(0, SAMPLED_COLLECTIONS) : []) {
          const docs = await db.collection(table.name).aggregate([{ $sample: { size: FIELD_SAMPLE } }], { maxTimeMS: timeoutMs }).toArray();
          const fields = inferColumns(docs);
          table.columns = fields.map((f) => f.name);
          table.types = fields.map((f) => f.type);
        }
        return tables;
      }),
  };
}
