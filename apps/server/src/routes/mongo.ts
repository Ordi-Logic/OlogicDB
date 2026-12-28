import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { DocumentAccess } from '@ologicdb/drivers';
import {
  EXPORT_MAX_ROWS, mongoAggregateSchema, mongoCountSchema, mongoDeleteSchema, mongoFavoriteSchema, mongoModifySchema, mongoExportSchema, mongoFindSchema,
} from '@ologicdb/shared';
import { audit } from '../audit';
import { requireUser } from '../auth';
import type { AppContext } from '../context';
import { toCsv, toJson } from '../encode';
import { HttpError } from '../errors';
import { remote } from '../remote';
import type { Connections } from './data';
import { abortSignal } from './query';

type Id = { Params: { id: string } };

/** Pipeline d'une requête portant sur cette collection ; null pour les autres. */
function pipelineOf(text: string, collection: string): string | null {
  const prefix = `{"collection": ${JSON.stringify(collection)}, "aggregate": `;
  // Tel que saisi quand il vient de l'onglet Agrégation.
  if (text.startsWith(prefix) && text.endsWith('}')) return text.slice(prefix.length, -1);
  try {
    const query = JSON.parse(text) as { collection?: unknown; aggregate?: unknown };
    return query.collection === collection && Array.isArray(query.aggregate) ? JSON.stringify(query.aggregate, null, 2) : null;
  } catch {
    return null;
  }
}

/** Écrans propres aux bases à documents ; refusés pour les autres moteurs. */
export function mongoRoutes(app: FastifyInstance, ctx: AppContext, { authorized, open }: Connections) {
  const BASE = '/api/connections/:id/mongo';

  async function access(req: FastifyRequest<Id>, timeoutMs?: number) {
    const user = await requireUser(ctx, req);
    const connection = await authorized(req, user);
    // Lecture seulement : le compte en lecture seule suffit aux lecteurs, quand il existe.
    const documents: DocumentAccess | undefined = open(connection, { timeoutMs, readOnly: user.role === 'reader' }).documents;
    if (!documents) throw new HttpError(400, 'unsupported_operation');
    return { user, connection, documents, rights: { admin: user.role === 'admin', write: user.role !== 'reader' } };
  }

  async function writer(req: FastifyRequest<Id>) {
    const result = await access(req, 60_000);
    if (!result.rights.write) throw new HttpError(403, 'forbidden');
    return result;
  }

  /** Une agrégation au format de l'éditeur de requêtes, pour l'historique commun. */
  const asQuery = (name: string, pipeline: string) => `{"collection": ${JSON.stringify(name)}, "aggregate": ${pipeline}}`;

  const database = z.object({ db: z.string().min(1) });
  const target = database.extend({ name: z.string().min(1) });
  const ref = ({ db, name }: { db: string; name: string }) => ({ database: db, name });

  app.get<Id>(`${BASE}/databases`, async (req) => {
    const { documents } = await access(req);
    return remote(() => documents.databases());
  });

  app.get<Id>(`${BASE}/collections`, async (req) => {
    const { documents } = await access(req);
    const { db } = database.parse(req.query);
    return remote(() => documents.collections(db));
  });

  app.get<Id>(`${BASE}/stats`, async (req) => {
    const { documents } = await access(req, 60_000);
    const { db } = database.parse(req.query);
    return remote(() => documents.stats(db));
  });

  app.get<Id>(`${BASE}/info`, async (req) => {
    const { documents } = await access(req);
    const query = target.parse(req.query);
    return remote(() => documents.info(ref(query)));
  });

  app.get<Id>(`${BASE}/fields`, async (req) => {
    const { documents } = await access(req);
    const query = target.parse(req.query);
    return remote(() => documents.fields(ref(query)));
  });

  app.post<Id>(`${BASE}/find`, async (req) => {
    const { documents, rights } = await access(req, 60_000);
    const query = mongoFindSchema.parse(req.body);
    return remote(() => documents.find(ref(query), query, rights));
  });

  app.post<Id>(`${BASE}/count`, async (req) => {
    const { documents, rights } = await access(req);
    const query = mongoCountSchema.parse(req.body);
    return remote(async () => ({ count: await documents.countMatching(ref(query), query.filter, rights) }));
  });

  app.get<Id>(`${BASE}/indexes`, async (req) => {
    const { documents } = await access(req);
    const query = target.parse(req.query);
    return remote(() => documents.indexes(ref(query)));
  });

  app.post<Id>(`${BASE}/modify`, async (req) => {
    const { user, connection, documents } = await writer(req);
    const input = mongoModifySchema.parse(req.body);
    const count = await remote(() => documents.modify(ref(input), input.keys, input));
    const field = input.set ? `$set ${input.set.path}` : `$unset ${input.unset}`;
    await audit(ctx, user.username, 'update', `${input.db}.${input.name}`, `${field}, ${count}`, connection.name);
    return { count };
  });

  app.post<Id>(`${BASE}/delete`, async (req) => {
    const { user, connection, documents } = await writer(req);
    const input = mongoDeleteSchema.parse(req.body);
    const count = await remote(() => documents.removeMany(ref(input), input.keys));
    await audit(ctx, user.username, 'delete', `${input.db}.${input.name}`, `${count}`, connection.name);
    return { count };
  });

  app.post<Id>(`${BASE}/aggregate`, async (req, reply) => {
    const { user, connection, documents, rights } = await access(req, 60_000);
    const { db, name, pipeline, limit } = mongoAggregateSchema.parse(req.body);
    const text = asQuery(name, pipeline);
    // Journalisée avant : interrompue, elle a pu écrire avec $out ou $merge.
    await audit(ctx, user.username, 'query', db, text, connection.name);
    const signal = abortSignal(reply);
    const started = Date.now();
    let ok = false;
    try {
      const result = await remote(() => documents.aggregate(ref({ db, name }), pipeline, { limit, signal }, rights));
      ok = true;
      return { ...result, durationMs: Date.now() - started };
    } finally {
      await ctx.repo().addQuery({ id: randomUUID(), userId: user.id, connectionId: connection.id, database: db, text, at: Date.now(), ok });
    }
  });

  /** Historique et favoris d'une collection, ouverts aussi aux lecteurs. */
  app.get<Id>(`${BASE}/aggregations`, async (req) => {
    const { user, connection } = await access(req);
    const { db, name } = target.parse(req.query);
    const queries = await ctx.repo().listQueries(user.id, connection.id);
    return queries.flatMap(({ id, database: from, text, name: label, at, ok }) => {
      const pipeline = from === db ? pipelineOf(text, name) : null;
      return pipeline === null ? [] : [{ id, pipeline, label, at, ok }];
    });
  });

  app.post<Id>(`${BASE}/aggregations`, async (req) => {
    const { user, connection } = await access(req);
    const { db, name, pipeline, label } = mongoFavoriteSchema.parse(req.body);
    const id = randomUUID();
    await ctx.repo().addQuery({ id, userId: user.id, connectionId: connection.id, database: db, text: asQuery(name, pipeline), name: label, at: Date.now() });
    return { id };
  });

  app.post<Id>(`${BASE}/export`, async (req, reply) => {
    const { user, connection, documents, rights } = await access(req, 60_000);
    const query = mongoExportSchema.parse(req.body);
    const page = await remote(() => documents.page(ref(query), query, EXPORT_MAX_ROWS, rights));
    await audit(ctx, user.username, 'export', `${query.db}.${query.name}`, `${query.format}, ${page.rows.length}`, connection.name);
    reply
      .header('content-type', query.format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8')
      .header('content-disposition', 'attachment')
      .header('x-ologicdb-truncated', page.hasMore ? '1' : '0');
    return query.format === 'csv' ? toCsv(page) : toJson(page);
  });
}
