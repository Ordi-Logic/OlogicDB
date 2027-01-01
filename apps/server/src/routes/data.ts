import { Readable } from 'node:stream';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Adapter, ObjectRef } from '@ologicdb/drivers';
import {
  AUDIT_CATEGORIES, browseSchema, COMMUNITY_AUDIT_DAYS, countSchema, DATA_ACTIONS, SECURITY_ACTIONS, deleteSchema, EXPORT_MAX_ROWS, exportSchema, insertSchema, updateSchema, type AuditEntry,
} from '@ologicdb/shared';
import { requireUser } from '../auth';
import type { AppContext } from '../context';
import { csvStream, jsonStream, toCsv, toDataPage, toJson } from '../encode';
import { HttpError } from '../errors';
import { hasFeature } from '../licensing/service';
import { remote } from '../remote';
import type { StoredConnection, StoredUser } from '../store';
import type { OpenOptions } from './connections';

type Id = { Params: { id: string } };

export interface Connections {
  authorized(req: FastifyRequest<Id>, user: StoredUser): Promise<StoredConnection>;
  open(connection: StoredConnection, options?: OpenOptions): Adapter;
  /** Comme `authorized`, pour une connexion désignée ailleurs que dans le chemin. */
  connection(id: string, user: StoredUser): Promise<StoredConnection>;
}

const ref = ({ db, schema, name }: { db: string; schema?: string; name: string }): ObjectRef => ({ database: db, schema, name });
const path = ({ db, schema, name }: { db: string; schema?: string; name: string }) => [db, schema, name].filter(Boolean).join('.');

export function dataRoutes(app: FastifyInstance, ctx: AppContext, { authorized, open }: Connections) {
  const BASE = '/api/connections/:id';
  const large = { bodyLimit: 8 * 1024 * 1024 };

  async function audit(user: StoredUser, connection: StoredConnection, action: AuditEntry['action'], target: string, detail: string) {
    await ctx.repo().addAudit({ at: Date.now(), username: user.username, action, connection: connection.name, target, detail: detail.slice(0, 500) });
  }

  async function access(req: FastifyRequest<Id>, timeoutMs?: number) {
    const user = await requireUser(ctx, req);
    const connection = await authorized(req, user);
    return { user, connection, adapter: open(connection, { timeoutMs }) };
  }

  /** Les lecteurs consultent et exportent, ils n'écrivent pas. */
  async function writer(req: FastifyRequest<Id>) {
    const result = await access(req);
    if (result.user.role === 'reader') throw new HttpError(403, 'forbidden');
    return result;
  }

  app.post<Id>(`${BASE}/browse`, async (req) => {
    const { adapter } = await access(req);
    const query = browseSchema.parse(req.body);
    return remote(async () => toDataPage(await adapter.browse(ref(query), query)));
  });

  app.post<Id>(`${BASE}/count`, async (req) => {
    const { adapter } = await access(req);
    const query = countSchema.parse(req.body);
    return remote(async () => ({ count: await adapter.count(ref(query), query.filters) }));
  });

  app.post<Id>(`${BASE}/export`, async (req, reply) => {
    const { user, connection, adapter } = await access(req, 60_000);
    const query = exportSchema.parse(req.body);
    const headers = (truncated: boolean) =>
      reply
        .header('content-type', query.format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8')
        .header('content-disposition', 'attachment')
        .header('x-ologicdb-truncated', truncated ? '1' : '0');
    const record = (count: number) => audit(user, connection, 'export', path(query), `${query.format}, ${count}`);
    const options = { ...query, limit: EXPORT_MAX_ROWS };

    if (adapter.export) {
      const source = await remote(() => adapter.export!(ref(query), options));
      let count = 0;
      const counted = (async function* () {
        for await (const batch of source.rows) {
          count += batch.length;
          yield batch;
        }
      })();
      const encode = query.format === 'csv' ? csvStream : jsonStream;
      async function* body() {
        try {
          yield* encode({ ...source, rows: counted });
        } finally {
          // Même interrompu, un export a laissé sortir des lignes.
          await record(count);
        }
      }
      headers(source.truncated);
      return reply.send(Readable.from(body()));
    }

    const page = await remote(() => adapter.browse(ref(query), { ...options, offset: 0 }));
    await record(page.rows.length);
    headers(page.hasMore);
    return query.format === 'csv' ? toCsv(page) : toJson(page);
  });

  app.post<Id>(`${BASE}/rows`, large, async (req) => {
    const { user, connection, adapter } = await writer(req);
    const input = insertSchema.parse(req.body);
    await remote(() => adapter.insert(ref(input), input));
    await audit(user, connection, 'insert', path(input), Object.keys(input.values ?? {}).join(', '));
    return { ok: true };
  });

  app.patch<Id>(`${BASE}/rows`, large, async (req) => {
    const { user, connection, adapter } = await writer(req);
    const input = updateSchema.parse(req.body);
    await remote(() => adapter.update(ref(input), input));
    const changed = Object.keys(input.values ?? {}).join(', ');
    await audit(user, connection, 'update', path(input), `${JSON.stringify(input.key)}${changed && ` : ${changed}`}${input.changeId ? ' (_id)' : ''}`);
    return { ok: true };
  });

  app.delete<Id>(`${BASE}/rows`, async (req) => {
    const { user, connection, adapter } = await writer(req);
    const input = deleteSchema.parse(req.body);
    await remote(() => adapter.remove(ref(input), input.key));
    await audit(user, connection, 'delete', path(input), JSON.stringify(input.key));
    return { ok: true };
  });

  app.get('/api/audit', async (req) => {
    await requireUser(ctx, req, 'admin');
    const { category } = z.object({ category: z.enum(AUDIT_CATEGORIES).optional() }).parse(req.query);
    const entries = await ctx.repo().listAudit(500, category && { data: DATA_ACTIONS, security: SECURITY_ACTIONS }[category]);
    if (await hasFeature(ctx, 'audit-full')) return entries;
    const since = Date.now() - COMMUNITY_AUDIT_DAYS * 86_400_000;
    return entries.filter((e) => e.at >= since);
  });
}
