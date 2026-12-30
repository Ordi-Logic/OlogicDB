import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { audit } from '../audit';
import { requireUser } from '../auth';
import type { AppContext } from '../context';
import { HttpError } from '../errors';
import { requireFeature } from '../licensing/service';
import { remote } from '../remote';
import type { Connections } from './data';

type Id = { Params: { id: string } };

/** Vue d'ensemble d'un serveur SQL et de ses bases. */
export function sqlServerRoutes(app: FastifyInstance, ctx: AppContext, { authorized, open }: Connections) {
  const BASE = '/api/connections/:id';

  /** Le serveur dans son ensemble est réservé aux administrateurs. */
  async function access(req: FastifyRequest<Id>, role?: 'admin') {
    const user = await requireUser(ctx, req, role);
    const connection = await authorized(req, user);
    return { user, connection, adapter: open(connection) };
  }

  async function server(req: FastifyRequest<Id>, role?: 'admin') {
    const { adapter, ...rest } = await access(req, role);
    if (!adapter.server) throw new HttpError(400, 'unsupported_operation');
    return { ...rest, server: adapter.server };
  }

  app.get<Id>(`${BASE}/server/databases`, async (req) => {
    const { server: s } = await server(req);
    return remote(() => s.databases());
  });

  app.get<Id>(`${BASE}/server/info`, async (req) => {
    const { server: s } = await server(req, 'admin');
    return remote(() => s.info());
  });

  app.get<Id>(`${BASE}/server/sessions`, async (req) => {
    const { server: s } = await server(req, 'admin');
    return remote(() => s.sessions());
  });

  app.post<Id>(`${BASE}/server/kill`, async (req) => {
    const { user, connection, server: s } = await server(req, 'admin');
    const { id } = z.object({ id: z.string().regex(/^\d{1,10}$/) }).parse(req.body);
    await remote(() => s.kill(id));
    await audit(ctx, user.username, 'ddl', 'session', `kill ${id}`, connection.name);
    return { ok: true };
  });

  // Lecture de la structure : ouverte à tous ceux qui ont la connexion.
  app.get<Id>(`${BASE}/diagram`, async (req) => {
    const user = await requireUser(ctx, req);
    await requireFeature(ctx, 'schema-tools');
    const adapter = open(await authorized(req, user), { timeoutMs: 60_000 });
    const { db } = z.object({ db: z.string().min(1) }).parse(req.query);
    if (!adapter.schema) throw new HttpError(400, 'unsupported_operation');
    return remote(() => adapter.schema!(db));
  });

  app.get<Id>(`${BASE}/tables`, async (req) => {
    const { adapter } = await access(req);
    const { db } = z.object({ db: z.string().min(1) }).parse(req.query);
    if (!adapter.tableStats) throw new HttpError(400, 'unsupported_operation');
    return remote(() => adapter.tableStats!(db));
  });
}
