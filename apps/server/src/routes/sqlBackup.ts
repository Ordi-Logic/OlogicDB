import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { sqlToolsVersion, type ToolEngine } from '@ologicdb/drivers';
import { MSSQL_BACKUP_FILE, ORACLE_BACKUP_FILE, serverBackupSchema, serverRestoreSchema, sqlRestoreSchema, type BackupSupport, type Engine } from '@ologicdb/shared';
import { audit } from '../audit';
import { requireUser } from '../auth';
import type { AppContext } from '../context';
import { HttpError } from '../errors';
import { remote } from '../remote';
import type { Connections } from './data';

type Id = { Params: { id: string } };

const TIMEOUT_MS = 30 * 60_000;

/** Elles contiennent les comptes et l'état du serveur. */
const SYSTEM: Partial<Record<Engine, string[]>> = {
  postgres: ['template0', 'template1'],
  mysql: ['mysql', 'information_schema', 'performance_schema', 'sys'],
  mariadb: ['mysql', 'information_schema', 'performance_schema', 'sys'],
  mssql: ['master', 'model', 'msdb', 'tempdb'],
  // Les autres schémas d'Oracle sont refusés par le pilote, qui les lit au catalogue.
  oracle: ['sys', 'system'],
};

function assertOwn(engine: Engine, database: string) {
  if (SYSTEM[engine]?.includes(database.toLowerCase())) throw new HttpError(403, 'forbidden_statement', database);
}

export function sqlBackupRoutes(app: FastifyInstance, ctx: AppContext, { authorized, open }: Connections) {
  const BASE = '/api/connections/:id/sql';
  const versions = new Map<ToolEngine, Promise<string | null>>();
  const version = (engine: ToolEngine) => {
    let found = versions.get(engine);
    // Des outils absents sont recherchés de nouveau : ils peuvent être installés sans redémarrer.
    if (!found) {
      found = sqlToolsVersion(engine, ctx.env.sqlTools).then((v) => {
        if (!v) versions.delete(engine);
        return v;
      });
      versions.set(engine, found);
    }
    return found;
  };

  async function access(req: FastifyRequest<Id>, role?: 'admin') {
    const user = await requireUser(ctx, req, role);
    const connection = await authorized(req, user);
    // Lecture seulement : le compte en lecture seule suffit aux lecteurs, quand il existe.
    const adapter = open(connection, { timeoutMs: TIMEOUT_MS, readOnly: user.role === 'reader' });
    return { user, connection, adapter };
  }

  async function support(engine: Engine): Promise<BackupSupport> {
    if (engine === 'sqlite') return { mode: 'file' };
    if (engine === 'mssql' || engine === 'oracle') return { mode: 'server' };
    if (engine === 'mongodb' || !(await version(engine))) return { mode: null };
    return { mode: 'file' };
  }

  /** La connexion, ses sauvegardes en fichier et leurs outils. */
  async function files(req: FastifyRequest<Id>, database: string, role?: 'admin') {
    const found = await access(req, role);
    const { engine } = found.connection;
    assertOwn(engine, database);
    const { backup } = found.adapter;
    if (!backup || (await support(engine)).mode !== 'file') throw new HttpError(400, 'unsupported_operation');
    return { ...found, backup };
  }

  app.get<Id>(`${BASE}/backup/support`, async (req) => {
    const { connection } = await access(req);
    return support(connection.engine);
  });

  app.get<Id>(`${BASE}/backup`, async (req, reply) => {
    const { db } = z.object({ db: z.string().min(1).max(128) }).parse(req.query);
    const { user, connection, backup } = await files(req, db);
    const stream = await remote(() => backup.dump(db, { tools: ctx.env.sqlTools, dir: ctx.env.dataDir }));
    await audit(ctx, user.username, 'export', db, 'backup', connection.name);
    const name = `${db}-${new Date().toISOString().slice(0, 10)}.${backup.extension}`;
    reply
      .header('content-type', 'application/octet-stream')
      .header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name)}`);
    return reply.send(stream);
  });

  app.post<Id>(`${BASE}/restore`, async (req) => {
    const { db, replace, confirm } = sqlRestoreSchema.parse(req.query);
    const { user, connection, adapter, backup } = await files(req, db, 'admin');
    if (replace === '1' && confirm !== db) throw new HttpError(400, 'confirmation_required');
    if (!(req.body instanceof Readable)) throw new HttpError(400, 'invalid_input');
    if (replace !== '1') {
      const existing = await remote(() => adapter.tableStats!(db));
      if (existing.length) throw new HttpError(409, 'restore_conflict', existing.slice(0, 20).map((t) => t.name).join(', '));
    }
    // Sur le volume de données : un fichier peut dépasser la place du dossier temporaire.
    const dir = await mkdtemp(path.join(ctx.env.dataDir, 'restore-'));
    let detail = replace === '1' ? 'restore, replace' : 'restore';
    try {
      const file = path.join(dir, 'archive');
      await pipeline(req.body, createWriteStream(file, { mode: 0o600 }));
      await remote(() => backup.restore(db, file, { replace: replace === '1', tools: ctx.env.sqlTools }));
      return { ok: true };
    } catch (err) {
      detail += ', error';
      throw err;
    } finally {
      await rm(dir, { recursive: true, force: true });
      await audit(ctx, user.username, 'import', db, detail, connection.name);
    }
  });

  /** SQL Server : le fichier reste sur son disque. */
  async function server(req: FastifyRequest<Id>, database: string, file: string) {
    const found = await access(req, 'admin');
    assertOwn(found.connection.engine, database);
    const expected = found.connection.engine === 'oracle' ? ORACLE_BACKUP_FILE : MSSQL_BACKUP_FILE;
    if (!expected.test(file)) throw new HttpError(400, 'invalid_input', 'path');
    const { serverBackup } = found.adapter;
    if (!serverBackup) throw new HttpError(400, 'unsupported_operation');
    return { ...found, serverBackup };
  }

  app.post<Id>(`${BASE}/server-backup`, async (req) => {
    const { db, path: file } = serverBackupSchema.parse(req.body);
    const { user, connection, serverBackup } = await server(req, db, file);
    await audit(ctx, user.username, 'export', db, `backup to ${file}`, connection.name);
    await remote(() => serverBackup.backup(db, file));
    return { ok: true };
  });

  app.post<Id>(`${BASE}/server-restore`, async (req) => {
    const { db, path: file, replace, confirm } = serverRestoreSchema.parse(req.body);
    const { user, connection, serverBackup } = await server(req, db, file);
    if (replace && confirm !== db) throw new HttpError(400, 'confirmation_required');
    await audit(ctx, user.username, 'import', db, `restore from ${file}${replace ? ', replace' : ''}`, connection.name);
    await remote(() => serverBackup.restore(db, file, { replace }));
    return { ok: true };
  });
}
