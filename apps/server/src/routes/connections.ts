import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { createAdapter, type Adapter, type ConnectionConfig } from '@ologicdb/drivers';
import { connectionSchema, type Connection, type ConnectionSummary } from '@ologicdb/shared';
import { requireUser } from '../auth';
import type { AppContext } from '../context';
import { HttpError } from '../errors';
import { remote } from '../remote';
import { resolveSqlitePath } from '../sqlitePath';
import type { StoredConnection, StoredUser } from '../store';
import { dataRoutes } from './data';

const publicConnection = ({ passwordEnc, ...c }: StoredConnection): Connection => ({ ...c, hasPassword: !!passwordEnc });
const summary = ({ id, name, engine }: StoredConnection): ConnectionSummary => ({ id, name, engine });

type Id = { Params: { id: string } };

export function connectionRoutes(app: FastifyInstance, ctx: AppContext) {
  const canAccess = (user: StoredUser, c: StoredConnection) => user.role === 'admin' || c.userIds.includes(user.id);

  async function find(id: string): Promise<StoredConnection> {
    const connection = await ctx.repo().getConnection(id);
    if (!connection) throw new HttpError(404, 'not_found');
    return connection;
  }

  /** Construit l'enregistrement à partir de la saisie, en conservant le mot de passe quand c'est sûr. */
  function build(body: unknown, id: string, previous: StoredConnection | null): StoredConnection {
    const { password, ...data } = connectionSchema.parse(body);
    let passwordEnc = password ? ctx.vault.encrypt(password, id) : null;
    if (password === undefined && previous?.passwordEnc) {
      // Sans cela, changer l'hôte enverrait le mot de passe enregistré à un autre serveur.
      const target = ['engine', 'host', 'port', 'username', 'srv', 'tls', 'tlsVerify'] as const;
      if (target.some((k) => data[k] !== previous[k])) throw new HttpError(400, 'password_required');
      passwordEnc = previous.passwordEnc;
    }
    return { ...data, id, passwordEnc };
  }

  function open(c: StoredConnection, timeoutMs?: number): Adapter {
    const config: ConnectionConfig = {
      ...c,
      timeoutMs,
      password: c.passwordEnc ? ctx.vault.decrypt(c.passwordEnc, c.id) : '',
      file: c.engine === 'sqlite' ? resolveSqlitePath(c.file, ctx.env.sqliteDirs, ctx.env.dataDir) : '',
    };
    return createAdapter(config);
  }

  /** Connexion demandée, si l'utilisateur y a droit. */
  async function authorized(req: FastifyRequest<Id>, user: StoredUser): Promise<StoredConnection> {
    const connection = await ctx.repo().getConnection(req.params.id);
    // Même réponse pour « inexistante » et « non autorisée ».
    if (!connection || !canAccess(user, connection)) throw new HttpError(404, 'not_found');
    return connection;
  }

  const explore = async (req: FastifyRequest<Id>) => open(await authorized(req, await requireUser(ctx, req)));

  app.get('/api/connections', async (req) => {
    const user = await requireUser(ctx, req);
    const all = await ctx.repo().listConnections();
    return user.role === 'admin' ? all.map(publicConnection) : all.filter((c) => canAccess(user, c)).map(summary);
  });

  app.post('/api/connections', async (req) => {
    await requireUser(ctx, req, 'admin');
    const connection = build(req.body, randomUUID(), null);
    await ctx.repo().saveConnection(connection);
    return publicConnection(connection);
  });

  app.put<Id>('/api/connections/:id', async (req) => {
    await requireUser(ctx, req, 'admin');
    const connection = build(req.body, req.params.id, await find(req.params.id));
    await ctx.repo().saveConnection(connection);
    return publicConnection(connection);
  });

  app.delete<Id>('/api/connections/:id', async (req) => {
    await requireUser(ctx, req, 'admin');
    await ctx.repo().deleteConnection(req.params.id);
    return { ok: true };
  });

  app.post('/api/connections/test', async (req) => {
    await requireUser(ctx, req, 'admin');
    const { id } = z.object({ id: z.string().optional() }).parse(req.body);
    const previous = id ? await find(id) : null;
    const connection = build(req.body, previous?.id ?? 'test', previous);
    return remote(async () => ({ version: await open(connection).test() }));
  });

  const query = z.object({ db: z.string().min(1), schema: z.string().optional(), name: z.string().optional() });

  dataRoutes(app, ctx, { authorized, open });

  app.get<Id>('/api/connections/:id/databases', async (req) => {
    const adapter = await explore(req);
    return remote(() => adapter.listDatabases());
  });

  app.get<Id>('/api/connections/:id/schemas', async (req) => {
    const adapter = await explore(req);
    const { db } = query.parse(req.query);
    return remote(async () => adapter.listSchemas?.(db) ?? []);
  });

  app.get<Id>('/api/connections/:id/objects', async (req) => {
    const adapter = await explore(req);
    const { db, schema } = query.parse(req.query);
    return remote(() => adapter.listObjects(db, schema));
  });

  app.get<Id>('/api/connections/:id/describe', async (req) => {
    const adapter = await explore(req);
    const { db, schema, name } = query.required({ name: true }).parse(req.query);
    return remote(() => adapter.describe({ database: db, schema, name }));
  });
}
