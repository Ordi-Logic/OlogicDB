import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { buildSchema, querySchema, saveQuerySchema, type SavedQuery } from '@ologicdb/shared';
import { requireUser } from '../auth';
import type { AppContext } from '../context';
import { toResultSet } from '../encode';
import { HttpError } from '../errors';
import { requireFeature } from '../licensing/service';
import { remote } from '../remote';
import type { StoredConnection, StoredQuery, StoredUser } from '../store';
import { canQuery } from './connections';
import type { Connections } from './data';

type Id = { Params: { id: string } };

const TIMEOUT_MS = 60_000;

/** Interrompt la requête côté base quand le navigateur abandonne. */
export function abortSignal(reply: FastifyReply): AbortSignal {
  const controller = new AbortController();
  reply.raw.on('close', () => {
    if (!reply.raw.writableFinished) controller.abort();
  });
  return controller.signal;
}

const publicQuery = ({ userId: _, connectionId: __, ...query }: StoredQuery): SavedQuery => query;

export function queryRoutes(app: FastifyInstance, ctx: AppContext, { authorized, open }: Connections) {
  const BASE = '/api/connections/:id';

  async function access(req: FastifyRequest<Id>) {
    const user = await requireUser(ctx, req);
    return { user, connection: await authorized(req, user) };
  }

  /** Pour saisir, enregistrer ou relire des requêtes. */
  async function author(req: FastifyRequest<Id>) {
    const result = await access(req);
    if (!canQuery(result.user, result.connection)) throw new HttpError(403, 'query_forbidden');
    return result;
  }

  const entry = (user: StoredUser, connection: StoredConnection, db: string, text: string): StoredQuery => ({
    id: randomUUID(), userId: user.id, connectionId: connection.id, database: db, text, at: Date.now(),
  });

  app.post<Id>(`${BASE}/query`, async (req, reply) => {
    const { user, connection } = await author(req);
    const { db, text, limit } = querySchema.parse(req.body);
    const adapter = open(connection, { timeoutMs: TIMEOUT_MS, readOnly: user.role === 'reader' });
    // Journalisé avant : une requête interrompue a pu modifier des données.
    await ctx.repo().addAudit({ at: Date.now(), username: user.username, action: 'query', connection: connection.name, target: db, detail: text.slice(0, 500) });

    const signal = abortSignal(reply);
    const started = Date.now();
    let ok = false;
    try {
      const rights = { admin: user.role === 'admin', write: user.role !== 'reader' };
      const sets = await remote(() => adapter.runQuery(db, text, { maxRows: limit, signal, rights }));
      ok = true;
      return { sets: sets.map(toResultSet), durationMs: Date.now() - started };
    } finally {
      await ctx.repo().addQuery({ ...entry(user, connection, db, text), ok });
    }
  });

  // Plan estimé : la requête n'est pas exécutée, mais elle atteint la base comme une saisie.
  app.post<Id>(`${BASE}/explain`, async (req, reply) => {
    const { user, connection } = await author(req);
    await requireFeature(ctx, 'schema-tools');
    const { db, text } = querySchema.parse(req.body);
    const adapter = open(connection, { timeoutMs: TIMEOUT_MS, readOnly: user.role === 'reader' });
    if (!adapter.explain) throw new HttpError(400, 'unsupported_operation');
    await ctx.repo().addAudit({ at: Date.now(), username: user.username, action: 'query', connection: connection.name, target: db, detail: `explain: ${text}`.slice(0, 500) });
    const signal = abortSignal(reply);
    return remote(() => adapter.explain!(db, text, signal));
  });

  // Le constructeur ne produit que des lectures : ouvert aussi aux lecteurs.
  app.post<Id>(`${BASE}/build`, async (req, reply) => {
    const { user, connection } = await access(req);
    const { db, spec } = buildSchema.parse(req.body);
    const adapter = open(connection, { timeoutMs: TIMEOUT_MS, readOnly: user.role === 'reader' });
    const signal = abortSignal(reply);
    const started = Date.now();
    const { text, set } = await remote(() => adapter.build(db, spec, { maxRows: spec.limit, signal }));
    return { text, sets: [toResultSet(set)], durationMs: Date.now() - started };
  });

  app.get<Id>(`${BASE}/schema`, async (req) => {
    const { connection } = await access(req);
    const { db } = z.object({ db: z.string().min(1) }).parse(req.query);
    const adapter = open(connection);
    return remote(() => adapter.listColumns(db));
  });

  app.get<Id>(`${BASE}/queries`, async (req) => {
    const { user, connection } = await author(req);
    return (await ctx.repo().listQueries(user.id, connection.id)).map(publicQuery);
  });

  app.post<Id>(`${BASE}/queries`, async (req) => {
    const { user, connection } = await author(req);
    const { db, text, name } = saveQuerySchema.parse(req.body);
    const query = { ...entry(user, connection, db, text), name };
    await ctx.repo().addQuery(query);
    return publicQuery(query);
  });

  app.delete<{ Params: { id: string; queryId: string } }>(`${BASE}/queries/:queryId`, async (req) => {
    const { user } = await access(req);
    await ctx.repo().deleteQuery(user.id, req.params.queryId);
    return { ok: true };
  });
}
