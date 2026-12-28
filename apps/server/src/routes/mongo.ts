import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { DocumentAccess } from '@ologicdb/drivers';
import { EXPORT_MAX_ROWS, mongoCountSchema, mongoExportSchema, mongoFindSchema } from '@ologicdb/shared';
import { audit } from '../audit';
import { requireUser } from '../auth';
import type { AppContext } from '../context';
import { toCsv, toJson } from '../encode';
import { HttpError } from '../errors';
import { remote } from '../remote';
import type { Connections } from './data';

type Id = { Params: { id: string } };

/** Écrans propres aux bases à documents ; refusés pour les autres moteurs. */
export function mongoRoutes(app: FastifyInstance, ctx: AppContext, { authorized, open }: Connections) {
  const BASE = '/api/connections/:id/mongo';

  async function access(req: FastifyRequest<Id>, timeoutMs?: number) {
    const user = await requireUser(ctx, req);
    const connection = await authorized(req, user);
    // Lecture seulement : le compte en lecture seule suffit aux lecteurs, quand il existe.
    const documents: DocumentAccess | undefined = open(connection, { timeoutMs, readOnly: user.role === 'reader' }).documents;
    if (!documents) throw new HttpError(400, 'unsupported_operation');
    return { user, connection, documents, rights: { admin: user.role === 'admin' } };
  }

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
