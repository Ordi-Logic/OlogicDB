import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { cellValue, mongoToolsVersion, type DocumentAccess, type ImportRow } from '@ologicdb/drivers';
import {
  csvField, mongoAffectedSchema, mongoAggregateSchema, mongoCountSchema, mongoDeleteSchema, mongoExplainSchema, mongoExportSchema, mongoFavoriteSchema,
  mongoFilterSaveSchema, PREVIEW_ROWS,
  gridfsDeleteSchema, gridfsDownloadSchema, gridfsListSchema, gridfsOrphansSchema, gridfsUpdateSchema, gridfsUploadSchema, PREVIEW_MAX_BYTES, previewType,
  mongoFindSchema, mongoImportSchema, mongoJobSchema, mongoModifySchema, type MongoField,
  mongoBackupSchema, mongoRestoreSchema, SYSTEM_DATABASES,
  trashConfigSchema, trashListSchema, trashPurgeSchema, trashRestoreSchema,
} from '@ologicdb/shared';
import { audit } from '../audit';
import { requireUser } from '../auth';
import type { AppContext } from '../context';
import { HttpError } from '../errors';
import { detectFormat, parseImport } from '../importFile';
import { createJobs } from '../jobs';
import { requireFeature } from '../licensing/service';
import { remote } from '../remote';
import type { Connections } from './data';
import { abortSignal } from './query';

type Id = { Params: { id: string } };

/** Filtre ou pipeline d'une requête portant sur cette collection ; null pour les autres. */
function partOf(text: string, collection: string, part: 'find' | 'aggregate'): string | null {
  const prefix = `{"collection": ${JSON.stringify(collection)}, "${part}": `;
  // Tel que saisi quand il vient des écrans.
  if (text.startsWith(prefix) && text.endsWith('}')) return text.slice(prefix.length, -1);
  try {
    const query = JSON.parse(text) as Record<string, unknown>;
    return query.collection === collection && query[part] && typeof query[part] === 'object' ? JSON.stringify(query[part], null, 2) : null;
  } catch {
    return null;
  }
}

/** Types rencontrés dans un échantillon du fichier, tel qu'il sera lu. */
function typesOf(rows: ImportRow[]): MongoField[] {
  const fields = new Map<string, Set<string>>();
  for (const row of rows.slice(0, 100)) {
    let doc: object = row;
    if ('document' in row) {
      try {
        doc = JSON.parse(String(row.document)) as object;
      } catch {
        continue;
      }
    }
    for (const [key, value] of Object.entries(doc)) {
      let types = fields.get(key);
      if (!types) fields.set(key, (types = new Set()));
      types.add(typeOf(value));
    }
  }
  return [...fields].map(([path, types]) => ({ path, types: [...types].sort() }));
}

const WRAPPED: Record<string, string> = { $oid: 'ObjectId', $date: 'date', $numberLong: 'Long', $numberDecimal: 'Decimal128', $binary: 'Binary' };
function typeOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  // CSV : le texte sera interprété à l'insertion.
  if (typeof value === 'string') return /^-?\d+(\.\d+)?$/.test(value) ? 'number' : /^\d{4}-\d{2}-\d{2}T/.test(value) ? 'date' : /^(true|false)$/.test(value) ? 'boolean' : 'string';
  if (typeof value === 'object') return WRAPPED[Object.keys(value)[0] ?? ''] ?? 'object';
  return typeof value;
}

/** Écrans propres aux bases à documents ; refusés pour les autres moteurs. */
export function mongoRoutes(app: FastifyInstance, ctx: AppContext, { authorized, open }: Connections) {
  const BASE = '/api/connections/:id/mongo';
  const jobs = createJobs();
  app.addHook('onClose', async () => jobs.stop());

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

  /** Au format de l'éditeur de requêtes, pour l'historique commun. */
  const asQuery = (name: string, body: string, part = 'aggregate') => `{"collection": ${JSON.stringify(name)}, "${part}": ${body}}`;

  /** Historique et favoris d'une collection, du plus récent au plus ancien. */
  async function saved(userId: string, connectionId: string, { db, name }: { db: string; name: string }, part: 'find' | 'aggregate') {
    const queries = await ctx.repo().listQueries(userId, connectionId);
    let history = 0;
    return queries.flatMap(({ id, database: from, text, name: label, at, ok }) => {
      const body = from === db ? partOf(text, name, part) : null;
      return body === null || (!label && ++history > 50) ? [] : [{ id, body, label, at, ok }];
    });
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

  // GridFS. Les envois arrivent en flux, sans passer par la mémoire.
  app.addContentTypeParser('application/octet-stream', (_req, payload, done) => done(null, payload));

  app.get<Id>(`${BASE}/gridfs`, async (req) => {
    const { documents } = await access(req, 60_000);
    const query = gridfsListSchema.parse(req.query);
    return remote(() => documents.files(ref(query), query));
  });

  app.post<Id>(`${BASE}/gridfs/upload`, async (req) => {
    const { user, connection, documents } = await writer(req);
    const query = gridfsUploadSchema.parse(req.query);
    if (!(req.body instanceof Readable)) throw new HttpError(400, 'invalid_input');
    const body = req.body;
    await remote(() => documents.upload(ref(query), query.filename, body));
    await audit(ctx, user.username, 'insert', `${query.db}.${query.name}`, query.filename, connection.name);
    return { ok: true };
  });

  app.get<Id>(`${BASE}/gridfs/download`, async (req, reply) => {
    const { user, connection, documents } = await access(req, 60_000);
    const query = gridfsDownloadSchema.parse(req.query);
    const file = await remote(() => documents.download(ref(query), { _id: query.id }));
    const type = query.preview === '1' && file.length <= PREVIEW_MAX_BYTES ? previewType(file.filename) : null;
    // Un aperçu livre aussi le contenu : il est journalisé comme un téléchargement.
    await audit(ctx, user.username, 'export', `${query.db}.${query.name}`, type ? `${file.filename} (preview)` : file.filename, connection.name);
    reply
      .header('content-type', type ? (type === 'text/plain' ? 'text/plain; charset=utf-8' : type) : 'application/octet-stream')
      .header('content-disposition', `${type ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.filename)}`)
      // Rien de ce fichier ne s'exécute. Le lecteur PDF du navigateur ne supporte pas le bac à sable.
      .header('content-security-policy', type === 'application/pdf' ? "default-src 'self'; frame-ancestors 'self'" : "sandbox; default-src 'none'; img-src 'self'; media-src 'self'; frame-ancestors 'self'")
      .header('content-length', file.length);
    return reply.send(file.stream);
  });

  app.patch<Id>(`${BASE}/gridfs/file`, async (req) => {
    const { user, connection, documents } = await writer(req);
    const input = gridfsUpdateSchema.parse(req.body);
    await remote(() => documents.updateFile(ref(input), input.key, input));
    await audit(ctx, user.username, 'update', `${input.db}.${input.name}`, input.key._id, connection.name);
    return { ok: true };
  });

  app.post<Id>(`${BASE}/gridfs/delete`, async (req) => {
    const { user, connection, documents } = await writer(req);
    const input = gridfsDeleteSchema.parse(req.body);
    const count = await remote(() => documents.removeFiles(ref(input), input.keys));
    await audit(ctx, user.username, 'delete', `${input.db}.${input.name}`, `${count}`, connection.name);
    return { count };
  });

  app.post<Id>(`${BASE}/gridfs/orphans`, async (req) => {
    const { user, connection, documents } = await writer(req);
    const input = gridfsOrphansSchema.parse(req.body);
    const result = await remote(() => documents.orphans(ref(input), input.remove));
    if (input.remove) await audit(ctx, user.username, 'delete', `${input.db}.${input.name}.chunks`, `orphans, ${result.count}`, connection.name);
    return result;
  });

  app.get<Id>(`${BASE}/schema`, async (req) => {
    const { documents } = await access(req, 60_000);
    const query = target.parse(req.query);
    return remote(() => documents.schema(ref(query)));
  });

  app.get<Id>(`${BASE}/values`, async (req) => {
    const { documents } = await access(req, 60_000);
    const query = target.extend({ field: z.string().min(1).max(1024) }).parse(req.query);
    return remote(() => documents.values(ref(query), query.field));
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

  app.post<Id>(`${BASE}/compact`, async (req) => {
    const { user, connection, documents } = await writer(req);
    const input = target.parse(req.body);
    const result = await remote(() => documents.compact(ref(input)));
    await audit(ctx, user.username, 'ddl', `${input.db}.${input.name}`, `compact, ${result.freed}`, connection.name);
    return result;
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

  // Sauvegarde et restauration : seulement quand les outils officiels sont installés.
  let tools: Promise<string | null> | undefined;
  // Des outils absents sont recherchés de nouveau : ils peuvent être installés sans redémarrer.
  const toolsVersion = () =>
    (tools ??= mongoToolsVersion(ctx.env.mongoTools).then((found) => {
      if (!found) tools = undefined;
      return found;
    }));
  async function requireTools(database: string) {
    // Elles contiennent les comptes et l'état du serveur.
    if (SYSTEM_DATABASES.includes(database)) throw new HttpError(403, 'forbidden_statement', database);
    if (!(await toolsVersion())) throw new HttpError(400, 'unsupported_operation', 'mongodump');
  }

  app.get<Id>(`${BASE}/tools`, async (req) => {
    await access(req);
    return { version: await toolsVersion() };
  });

  app.get<Id>(`${BASE}/backup`, async (req, reply) => {
    const { user, connection, documents } = await access(req, 60_000);
    const { db, gzip } = mongoBackupSchema.parse(req.query);
    await requireTools(db);
    const stream = await remote(() => documents.dump(db, { gzip: gzip === '1', tools: ctx.env.mongoTools }));
    await audit(ctx, user.username, 'export', db, 'mongodump', connection.name);
    const file = `${db}-${new Date().toISOString().slice(0, 10)}.archive${gzip === '1' ? '.gz' : ''}`;
    reply
      .header('content-type', 'application/octet-stream')
      .header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(file)}`);
    return reply.send(stream);
  });

  app.post<Id>(`${BASE}/restore`, async (req) => {
    const { user, connection, documents } = await access(req, 60_000);
    if (user.role !== 'admin') throw new HttpError(403, 'forbidden');
    const { db, replace, confirm } = mongoRestoreSchema.parse(req.query);
    await requireTools(db);
    if (replace === '1' && confirm !== db) throw new HttpError(400, 'confirmation_required');
    if (!(req.body instanceof Readable)) throw new HttpError(400, 'invalid_input');
    // Sur le volume de données : une archive peut dépasser la place du dossier temporaire.
    const dir = await mkdtemp(path.join(ctx.env.dataDir, 'restore-'));
    let detail = replace === '1' ? 'mongorestore --drop' : 'mongorestore';
    try {
      const file = path.join(dir, 'archive');
      await pipeline(req.body, createWriteStream(file, { mode: 0o600 }));
      const report = await remote(() => documents.restore(db, file, { replace: replace === '1', tools: ctx.env.mongoTools }));
      detail += `, ${report.restored} + ${report.failed} errors`;
      return report;
    } finally {
      await rm(dir, { recursive: true, force: true });
      await audit(ctx, user.username, 'import', db, detail, connection.name);
    }
  });

  // Corbeille : consultable par tous, gérée par qui peut écrire.
  app.get<Id>(`${BASE}/trash`, async (req) => {
    const { documents } = await access(req, 60_000);
    const query = trashListSchema.parse(req.query);
    return remote(() => documents.trash(ref(query), query));
  });

  app.put<Id>(`${BASE}/trash`, async (req) => {
    const { user, connection, documents } = await writer(req);
    const input = trashConfigSchema.parse(req.body);
    await remote(() => documents.configureTrash(ref(input), input.days));
    await audit(ctx, user.username, 'ddl', `${input.db}.${input.name}`, `trash, ${input.days === null ? 'off' : `${input.days} d`}`, connection.name);
    return { ok: true };
  });

  app.post<Id>(`${BASE}/trash/restore`, async (req) => {
    const { user, connection, documents } = await writer(req);
    const input = trashRestoreSchema.parse(req.body);
    const result = await remote(() => documents.restoreTrash(ref(input), input.keys));
    await audit(ctx, user.username, 'insert', `${input.db}.${input.name}`, `trash restore, ${result.restored}`, connection.name);
    return result;
  });

  app.post<Id>(`${BASE}/trash/purge`, async (req) => {
    const { user, connection, documents } = await writer(req);
    const input = trashPurgeSchema.parse(req.body);
    if (!input.keys && input.confirm !== input.name) throw new HttpError(400, 'confirmation_required');
    const count = await remote(() => documents.purgeTrash(ref(input), input.keys));
    await audit(ctx, user.username, 'delete', `${input.db}._trash_${input.name}`, `${input.keys ? 'purge' : 'empty'}, ${count}`, connection.name);
    return { count };
  });

  app.post<Id>(`${BASE}/aggregate`, async (req, reply) => {
    const { user, connection, documents, rights } = await access(req, 60_000);
    const { db, name, pipeline, limit, preview } = mongoAggregateSchema.parse(req.body);
    // Aperçu d'une étape : jamais d'écriture, quels que soient les droits, et rien à retenir.
    if (preview) {
      const started = Date.now();
      const result = await remote(() => documents.aggregate(ref({ db, name }), pipeline, { limit: PREVIEW_ROWS, signal: abortSignal(reply), preview }, rights));
      return { ...result, durationMs: Date.now() - started };
    }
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
    const entries = await saved(user.id, connection.id, target.parse(req.query), 'aggregate');
    return entries.map(({ body, ...e }) => ({ ...e, pipeline: body }));
  });

  app.get<Id>(`${BASE}/filters`, async (req) => {
    const { user, connection } = await access(req);
    const entries = await saved(user.id, connection.id, target.parse(req.query), 'find');
    return entries.map(({ body, ...e }) => ({ ...e, text: body }));
  });

  app.post<Id>(`${BASE}/filters`, async (req) => {
    const { user, connection } = await access(req);
    const { db, name, filter, label } = mongoFilterSaveSchema.parse(req.body);
    const text = asQuery(name, filter, 'find');
    // Le même filtre réappliqué n'occupe pas une nouvelle ligne.
    const [last] = await ctx.repo().listQueries(user.id, connection.id);
    if (!label && last && !last.name && last.database === db && last.text === text) return { id: last.id };
    const id = randomUUID();
    await ctx.repo().addQuery({ id, userId: user.id, connectionId: connection.id, database: db, text, name: label, at: Date.now() });
    return { id };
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
    // Première lecture avant de répondre : un filtre refusé doit donner une erreur, pas un fichier.
    const open = async () => {
      const source = documents.stream(ref(query), query, rights);
      return { source, first: await remote(() => source.next()) };
    };
    const columns = new Set<string>();
    if (query.format === 'csv') {
      // Les documents n'ont pas tous les mêmes champs : une première passe donne les colonnes.
      const { source, first } = await open();
      const add = (text: string) => Object.keys(JSON.parse(text) as object).forEach((c) => columns.add(c));
      await remote(async () => {
        if (!first.done) add(first.value);
        for await (const text of source) add(text);
      });
    }
    const { source, first } = await open();
    const header = [...columns];
    let count = 0;
    const line = (text: string) => {
      if (query.format === 'ndjson') return `${text}\n`;
      if (query.format === 'json') return `${count ? ',\n' : ''}${text}`;
      const doc = JSON.parse(text) as Record<string, unknown>;
      return `${header.map((c) => csvField(cellValue(doc[c]))).join(',')}\r\n`;
    };
    async function* body() {
      try {
        if (query.format === 'json') yield '[\n';
        if (query.format === 'csv') yield `\uFEFF${header.map(csvField).join(',')}\r\n`;
        for (let next = first; !next.done; next = await source.next()) {
          yield line(next.value);
          count++;
        }
        if (query.format === 'json') yield '\n]\n';
      } finally {
        await source.return(undefined);
        await audit(ctx, user.username, 'export', `${query.db}.${query.name}`, `${query.format}, ${count}`, connection.name);
      }
    }
    const types = { csv: 'text/csv', json: 'application/json', ndjson: 'application/x-ndjson' };
    reply.header('content-type', `${types[query.format]}; charset=utf-8`).header('content-disposition', 'attachment');
    return reply.send(Readable.from(body()));
  });

  app.post<Id>(`${BASE}/explain`, async (req) => {
    const { documents, rights } = await access(req, 60_000);
    await requireFeature(ctx, 'schema-tools');
    const query = mongoExplainSchema.parse(req.body);
    return remote(() => documents.explain(ref(query), query, rights));
  });

  app.post<Id>(`${BASE}/affected`, async (req) => {
    const { documents, rights } = await writer(req);
    const input = mongoAffectedSchema.parse(req.body);
    return remote(() => documents.affected(ref(input), input, input.change, rights));
  });

  app.post<Id>(`${BASE}/jobs`, async (req) => {
    const { user, connection, documents, rights } = await writer(req);
    const input = mongoJobSchema.parse(req.body);
    const everything = !input.keys && ['', '{}'].includes((input.filter ?? '').replace(/\s/g, ''));
    if (!input.change && everything && input.confirm !== input.name) throw new HttpError(400, 'confirmation_required');
    const { count } = await remote(() => documents.affected(ref(input), input, input.change, rights));
    if (count !== input.expected) throw new HttpError(409, 'count_changed', String(count));

    const action = input.change ? 'update' : 'delete';
    const target = `${input.db}.${input.name}`;
    const detail = input.change ? `${input.change.op} ${input.change.field}, ` : '';
    const filter = input.keys ? `${input.keys.length} _id` : (input.filter ?? '');
    await audit(ctx, user.username, action, target, `${detail}${count} : ${filter}`, connection.name);
    return jobs.start(
      user.id,
      count,
      (signal, progress) => documents.batch(ref(input), input, input.change, rights, { signal, progress }),
      (job) => audit(ctx, user.username, action, target, `${detail}${job.state}, ${job.done}/${job.total}`, connection.name),
    );
  });

  app.get<Id & { Params: { job: string } }>(`${BASE}/jobs/:job`, async (req) => {
    const { user } = await writer(req);
    const job = jobs.get(user.id, req.params.job);
    if (!job) throw new HttpError(404, 'not_found');
    return job;
  });

  app.delete<Id & { Params: { job: string } }>(`${BASE}/jobs/:job`, async (req) => {
    const { user } = await writer(req);
    jobs.cancel(user.id, req.params.job);
    return { ok: true };
  });

  app.post<Id>(`${BASE}/import`, { bodyLimit: 32 * 1024 * 1024 }, async (req) => {
    const { user, connection, documents } = await writer(req);
    const input = mongoImportSchema.parse(req.body);
    const format = input.format ?? detectFormat(input.content);
    const rows = await remote(async () => parseImport(input.content, format, true));
    if (input.preview) {
      const samples = rows.slice(0, 5).map((row) => ('document' in row ? String(row.document) : JSON.stringify(row)));
      return { format, count: rows.length, samples, fields: typesOf(rows) };
    }
    let detail: string = format;
    try {
      const report = await remote(() => documents.load(ref(input), rows, { stopOnError: input.stopOnError }));
      detail += `, ${report.inserted} + ${report.failed} errors`;
      return report;
    } finally {
      await audit(ctx, user.username, 'import', `${input.db}.${input.name}`, detail, connection.name);
    }
  });
}
