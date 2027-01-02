import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { createAdapter, type Adapter, type ConnectionConfig } from '@ologicdb/drivers';
import { connectionSchema, type Connection, type ConnectionSummary } from '@ologicdb/shared';
import { loadAiSettings } from '../ai/settings';
import { hasFeature } from '../licensing/service';
import { audit } from '../audit';
import { requireUser } from '../auth';
import type { AppContext } from '../context';
import { HttpError } from '../errors';
import { maskUri, remote } from '../remote';
import { resolveSqlitePath } from '../sqlitePath';
import type { StoredConnection, StoredUser } from '../store';
import { adminRoutes } from './admin';
import { assistantRoutes } from './ai';
import { compareRoutes } from './compare';
import { dataRoutes } from './data';
import { mongoRoutes } from './mongo';
import { mongoServerRoutes } from './mongoServer';
import { reportRoutes } from './reports';
import { queryRoutes } from './query';
import { sqlBackupRoutes } from './sqlBackup';
import { sqlServerRoutes } from './sqlServer';

const publicConnection = ({ passwordEnc, readPasswordEnc, uriEnc: _, ...c }: StoredConnection, uri: string): Connection => ({
  ...c,
  useUri: !!c.useUri,
  ...(uri ? { uriMasked: maskUri(uri) } : {}),
  readUsername: c.readUsername ?? '',
  ai: !!c.ai,
  disabled: !!c.disabled,
  hasPassword: !!passwordEnc,
  hasReadPassword: !!readPasswordEnc,
});

/** Un lecteur ne saisit des requêtes que si la base elle-même l'empêche d'écrire. */
export const canQuery = (user: StoredUser, c: StoredConnection) =>
  user.role !== 'reader' || c.engine === 'sqlite' || !!c.readUsername;

type Id = { Params: { id: string } };
export interface OpenOptions {
  timeoutMs?: number;
  readOnly?: boolean;
}

export function connectionRoutes(app: FastifyInstance, ctx: AppContext) {
  const canAccess = (user: StoredUser, c: StoredConnection) => user.role === 'admin' || c.userIds.includes(user.id);

  const show = (c: StoredConnection) => publicConnection(c, c.uriEnc ? ctx.vault.decrypt(c.uriEnc, `${c.id}:uri`) : '');

  async function find(id: string): Promise<StoredConnection> {
    const connection = await ctx.repo().getConnection(id);
    if (!connection) throw new HttpError(404, 'not_found');
    return connection;
  }

  /** Construit l'enregistrement à partir de la saisie, en conservant les mots de passe quand c'est sûr. */
  function build(body: unknown, id: string, previous: StoredConnection | null): StoredConnection {
    const { password, readPassword, uri, ...data } = connectionSchema.parse(body);
    const keptUri = data.useUri && !uri ? (previous?.uriEnc ?? null) : null;
    if (data.useUri && !uri && !keptUri) throw new HttpError(400, 'invalid_input', 'uri');

    // Sans cela, changer l'hôte enverrait un mot de passe enregistré à un autre serveur.
    function secret(given: string | undefined, kept: string | null | undefined, user: 'username' | 'readUsername', context: string) {
      if (given !== undefined) return given ? ctx.vault.encrypt(given, context) : null;
      if (!previous || !kept) return null;
      const target = ['engine', 'host', 'port', user, 'srv', 'tls', 'tlsVerify', 'useUri'] as const;
      // Une nouvelle URI peut désigner un autre serveur.
      if (uri || target.some((k) => data[k] !== (k === 'useUri' ? !!previous.useUri : previous[k]))) throw new HttpError(400, 'password_required');
      return kept;
    }

    return {
      ...data,
      id,
      // L'activation se change à part : modifier une connexion ne la réactive pas.
      disabled: !!previous?.disabled,
      uriEnc: data.useUri ? (uri ? ctx.vault.encrypt(uri, `${id}:uri`) : keptUri) : null,
      // Avec une URI, les identifiants y sont : aucun autre mot de passe n'est gardé.
      passwordEnc: data.useUri ? null : secret(password, previous?.passwordEnc, 'username', id),
      readPasswordEnc: data.readUsername ? secret(readPassword, previous?.readPasswordEnc, 'readUsername', `${id}:read`) : null,
    };
  }

  function open(c: StoredConnection, { timeoutMs, readOnly = false }: OpenOptions = {}): Adapter {
    const decrypt = (value: string | null | undefined, context: string) => (value ? ctx.vault.decrypt(value, context) : '');
    // En lecture seule : le compte dédié quand il existe (SQLite ouvre le fichier sans droit d'écriture).
    const account =
      readOnly && c.readUsername
        ? { username: c.readUsername, password: decrypt(c.readPasswordEnc, `${c.id}:read`) }
        : c.useUri
          ? { username: '', password: '' }
          : { username: c.username, password: decrypt(c.passwordEnc, c.id) };
    const config: ConnectionConfig = {
      ...c,
      ...account,
      uri: c.useUri ? decrypt(c.uriEnc, `${c.id}:uri`) : undefined,
      readOnly,
      timeoutMs,
      file: c.engine === 'sqlite' ? resolveSqlitePath(c.file, ctx.env.sqliteDirs, ctx.env.dataDir) : '',
    };
    return createAdapter(config);
  }

  /** Connexion demandée, si l'utilisateur y a droit. */
  const authorized = (req: FastifyRequest<Id>, user: StoredUser) => accessible(req.params.id, user);

  async function accessible(id: string, user: StoredUser): Promise<StoredConnection> {
    const connection = await ctx.repo().getConnection(id);
    // Même réponse pour « inexistante » et « non autorisée ».
    if (!connection || !canAccess(user, connection)) throw new HttpError(404, 'not_found');
    if (connection.disabled) throw new HttpError(409, 'connection_disabled');
    return connection;
  }

  const explore = async (req: FastifyRequest<Id>) => open(await authorized(req, await requireUser(ctx, req)));

  app.get('/api/connections', async (req) => {
    const user = await requireUser(ctx, req);
    const all = await ctx.repo().listConnections();
    const enabled = (await loadAiSettings(ctx)).enabled && (await hasFeature(ctx, 'ai-assistant'));
    const summary = (c: StoredConnection): ConnectionSummary => ({
      id: c.id, name: c.name, engine: c.engine, canQuery: canQuery(user, c), assistant: enabled && !!c.ai && canQuery(user, c),
    });
    return user.role === 'admin'
      ? all.map((c) => ({ ...show(c), canQuery: true, assistant: enabled && !!c.ai }))
      : all.filter((c) => !c.disabled && canAccess(user, c)).map(summary);
  });

  app.post('/api/connections', async (req) => {
    const admin = await requireUser(ctx, req, 'admin');
    const connection = build(req.body, randomUUID(), null);
    await ctx.repo().saveConnection(connection);
    await audit(ctx, admin.username, 'connection', connection.name, `create, ${connection.engine}`);
    return show(connection);
  });

  app.put<Id>('/api/connections/:id', async (req) => {
    const admin = await requireUser(ctx, req, 'admin');
    const connection = build(req.body, req.params.id, await find(req.params.id));
    await ctx.repo().saveConnection(connection);
    await audit(ctx, admin.username, 'connection', connection.name, `update, ${connection.engine}, users: ${connection.userIds.length}`);
    return show(connection);
  });

  app.patch<Id>('/api/connections/:id', async (req) => {
    const admin = await requireUser(ctx, req, 'admin');
    const { disabled } = z.object({ disabled: z.boolean() }).parse(req.body);
    const connection = { ...(await find(req.params.id)), disabled };
    await ctx.repo().saveConnection(connection);
    await audit(ctx, admin.username, 'connection', connection.name, disabled ? 'disable' : 'enable');
    return show(connection);
  });

  app.delete<Id>('/api/connections/:id', async (req) => {
    const admin = await requireUser(ctx, req, 'admin');
    const connection = await find(req.params.id);
    await ctx.repo().deleteConnection(connection.id);
    await audit(ctx, admin.username, 'connection', connection.name, 'delete');
    return { ok: true };
  });

  app.post('/api/connections/test', async (req) => {
    await requireUser(ctx, req, 'admin');
    const { id } = z.object({ id: z.string().optional() }).parse(req.body);
    const previous = id ? await find(id) : null;
    const connection = build(req.body, previous?.id ?? 'test', previous);
    return remote(async () => {
      const version = await open(connection).test();
      // Le compte de lecture est vérifié aussi : une erreur ici bloquerait les lecteurs.
      if (connection.readUsername && connection.engine !== 'sqlite') await open(connection, { readOnly: true }).test();
      return { version };
    });
  });

  const query = z.object({ db: z.string().min(1), schema: z.string().optional(), name: z.string().optional() });

  const access = { authorized, open, connection: accessible };
  dataRoutes(app, ctx, access);
  mongoRoutes(app, ctx, access);
  mongoServerRoutes(app, ctx, access);
  sqlServerRoutes(app, ctx, access);
  queryRoutes(app, ctx, access);
  reportRoutes(app, ctx, access);
  assistantRoutes(app, ctx, access);
  adminRoutes(app, ctx, access);
  compareRoutes(app, ctx, access);
  sqlBackupRoutes(app, ctx, access);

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
