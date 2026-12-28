import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  ADMIN_ONLY, ADMIN_SUPPORT, adminSchema, CAPABILITIES, destroys, importSchema, type AdminOp, type AuditEntry,
} from '@ologicdb/shared';
import { requireUser } from '../auth';
import type { AppContext } from '../context';
import { HttpError } from '../errors';
import { parseImport } from '../importFile';
import { remote } from '../remote';
import type { StoredConnection, StoredUser } from '../store';
import type { Connections } from './data';

type Id = { Params: { id: string } };

const TIMEOUT_MS = 60_000;

/** Objet visé, pour le journal. */
function targetOf(db: string, op: AdminOp): string {
  if ('username' in op) return op.host ? `${op.username}@${op.host}` : op.username;
  if (op.kind === 'createDatabase' || op.kind === 'dropDatabase') return op.name;
  return [db, op.schema, op.name].filter(Boolean).join('.');
}

export function adminRoutes(app: FastifyInstance, ctx: AppContext, { authorized, open }: Connections) {
  const BASE = '/api/connections/:id';

  /** Les lecteurs ne modifient ni la structure ni les données. */
  async function access(req: FastifyRequest<Id>) {
    const user = await requireUser(ctx, req);
    const connection = await authorized(req, user);
    if (user.role === 'reader') throw new HttpError(403, 'forbidden');
    return { user, connection };
  }

  const audit = (user: StoredUser, connection: StoredConnection, action: AuditEntry['action'], target: string, detail: string) =>
    ctx.repo().addAudit({ at: Date.now(), username: user.username, action, connection: connection.name, target, detail: detail.slice(0, 500) });

  app.post<Id>(`${BASE}/admin`, async (req) => {
    const { user, connection } = await access(req);
    const { db, op, preview, confirm } = adminSchema.parse(req.body);
    if (ADMIN_ONLY.includes(op.kind) && user.role !== 'admin') throw new HttpError(403, 'forbidden');
    if (!ADMIN_SUPPORT[connection.engine].includes(op.kind)) throw new HttpError(400, 'unsupported_operation', op.kind);

    const adapter = open(connection, { timeoutMs: TIMEOUT_MS });
    const plan = await remote(() => adapter.planAdmin(db, op, { admin: user.role === 'admin', write: true }));
    if (preview) return { statements: plan.statements };

    const expected = destroys(op);
    if (expected !== null && confirm !== expected) throw new HttpError(400, 'confirmation_required');
    // Journalisé avant : une opération en plusieurs instructions peut échouer à mi-chemin.
    await audit(user, connection, 'username' in op ? 'dbuser' : 'ddl', targetOf(db, op), plan.statements.join('; '));
    await remote(() => plan.execute());
    return { statements: plan.statements };
  });

  app.get<Id>(`${BASE}/users`, async (req) => {
    const { user, connection } = await access(req);
    if (user.role !== 'admin') throw new HttpError(403, 'forbidden');
    const { db } = z.object({ db: z.string().min(1) }).parse(req.query);
    const adapter = open(connection);
    return remote(() => adapter.listUsers(db));
  });

  app.post<Id>(`${BASE}/import`, { bodyLimit: 32 * 1024 * 1024 }, async (req) => {
    const { user, connection } = await access(req);
    const { db, schema, name, format, content } = importSchema.parse(req.body);
    const adapter = open(connection, { timeoutMs: TIMEOUT_MS });
    const target = [db, schema, name].filter(Boolean).join('.');
    let detail = format as string;
    try {
      const count = await remote(async () => {
        const rows = parseImport(content, format, CAPABILITIES[connection.engine].documents);
        return adapter.importRows({ database: db, schema, name }, rows);
      });
      detail += `, ${count}`;
      return { count };
    } catch (err) {
      // MongoDB peut avoir écrit une partie du fichier avant d'échouer.
      detail += `, ${(err as HttpError).detail ?? 'error'}`;
      throw err;
    } finally {
      await audit(user, connection, 'import', target, detail);
    }
  });
}
