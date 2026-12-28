import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { mongoAccountSchema } from '@ologicdb/shared';
import { audit } from '../audit';
import { requireUser } from '../auth';
import type { AppContext } from '../context';
import { HttpError } from '../errors';
import { remote } from '../remote';
import type { Connections } from './data';

type Id = { Params: { id: string } };

/** Serveur et comptes MongoDB : réservés aux administrateurs. */
export function mongoServerRoutes(app: FastifyInstance, ctx: AppContext, { authorized, open }: Connections) {
  const BASE = '/api/connections/:id/mongo/server';

  async function access(req: FastifyRequest<Id>) {
    const user = await requireUser(ctx, req, 'admin');
    const connection = await authorized(req, user);
    const documents = open(connection).documents;
    if (!documents) throw new HttpError(400, 'unsupported_operation');
    return { user, connection, documents };
  }

  app.get<Id>(`${BASE}/status`, async (req) => {
    const { documents } = await access(req);
    return remote(() => documents.serverStatus());
  });

  app.get<Id>(`${BASE}/operations`, async (req) => {
    const { documents } = await access(req);
    return remote(() => documents.operations());
  });

  app.post<Id>(`${BASE}/kill`, async (req) => {
    const { user, connection, documents } = await access(req);
    const { id } = z.object({ id: z.string().min(1).max(200) }).parse(req.body);
    await remote(() => documents.killOperation(id));
    await audit(ctx, user.username, 'ddl', 'admin', `killOp ${id}`, connection.name);
    return { ok: true };
  });

  app.get<Id>(`${BASE}/accounts`, async (req) => {
    const { documents } = await access(req);
    return remote(() => documents.accounts());
  });

  app.get<Id>(`${BASE}/roles`, async (req) => {
    const { documents } = await access(req);
    const { db } = z.object({ db: z.string().min(1) }).parse(req.query);
    return remote(() => documents.roles(db));
  });

  app.post<Id>(`${BASE}/accounts`, async (req) => {
    const { user, connection, documents } = await access(req);
    const op = mongoAccountSchema.parse(req.body);
    await remote(() => documents.manageAccount(op));
    // Jamais le mot de passe au journal.
    const name = 'user' in op ? op.user : op.role;
    await audit(ctx, user.username, 'dbuser', `${op.db}.${name}`, op.kind, connection.name);
    return { ok: true };
  });
}
