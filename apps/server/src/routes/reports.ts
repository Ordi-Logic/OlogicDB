import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  REPORT_MAX_SOURCE_ROWS, reportRunSchema, reportSaveSchema,
  type BuilderSpec, type ReportNode, type ReportResult, type ReportSource, type ReportSpec, type SavedReport,
} from '@ologicdb/shared';
import type { Adapter, RawValue } from '@ologicdb/drivers';
import { requireUser } from '../auth';
import type { AppContext } from '../context';
import { toResultSet } from '../encode';
import { HttpError } from '../errors';
import { requireFeature } from '../licensing/service';
import { remote } from '../remote';
import { buildReport, type LoadedSource } from '../report/engine';
import type { StoredConnection, StoredReport, StoredUser } from '../store';
import type { Connections } from './data';
import { abortSignal } from './query';

type Id = { Params: { id: string } };

const TIMEOUT_MS = 60_000;

const publicReport = ({ userId: _, ...report }: StoredReport): SavedReport => report;

/** Les colonnes d'une source que le rapport utilise. */
function neededColumns(spec: ReportSpec, index: number): string[] {
  const used = [...spec.columns, ...spec.groups, ...spec.measures, ...spec.filters, ...spec.joins.flatMap((j) => j.on.map((o) => o.left))]
    .filter((r) => r.source === index && r.column !== '*')
    .map((r) => r.column);
  if (index > 0) used.push(...spec.joins[index - 1]!.on.map((o) => o.right));
  return [...new Set(used)];
}

/** MongoDB : les cellules des types BSON sont du JSON étendu ; on en tire la valeur. */
function fromExtendedJson(value: RawValue): RawValue {
  if (typeof value !== 'string' || !value.startsWith('{"$')) return value;
  const found = /^\{"\$(?:oid|date|numberDecimal|numberLong|numberDouble)":"([^"]*)"\}$/.exec(value);
  return found ? found[1]! : value;
}

/** Une date saisie en texte ne trouverait rien dans un champ de type date. */
const mongoValue = (type: string, value: string | undefined) =>
  type === 'date' && value && /^\d{4}-\d{2}-\d{2}/.test(value) && !Number.isNaN(Date.parse(value))
    ? JSON.stringify({ $date: new Date(value).toISOString() })
    : value;

async function loadSource(adapter: Adapter, connection: StoredConnection, spec: ReportSpec, index: number, signal: AbortSignal): Promise<LoadedSource> {
  const { db, schema, name } = spec.sources[index]!;
  const mongo = connection.engine === 'mongodb';
  const description = await adapter.describe({ database: db, schema, name });
  const types = new Map(description.columns.map((c) => [c.name, c.type]));
  let columns = neededColumns(spec, index);
  // Un rapport qui ne fait que compter des lignes lit tout de même une colonne.
  if (!columns.length) columns = [description.columns[0]?.name ?? '_id'];

  const filters = spec.filters
    // « est vide » sur une source jointe s'évalue après la jointure.
    .filter((f) => f.source === index && !(index > 0 && f.op === 'isNull'))
    .map((f) => ({ table: 0, column: f.column, op: f.op, value: mongo ? mongoValue(types.get(f.column) ?? '', f.value) : f.value }));
  const build: BuilderSpec = {
    from: { schema, name },
    joins: [],
    columns: columns.map((column) => ({ table: 0, column })),
    filters,
    sort: [],
    limit: REPORT_MAX_SOURCE_ROWS + 1,
  };
  const { set } = await adapter.build(db, build, { maxRows: build.limit, signal });
  if (set.rows.length > REPORT_MAX_SOURCE_ROWS) throw new HttpError(422, 'report_too_large', name);
  return {
    columns,
    types: columns.map((c) => types.get(c) ?? ''),
    rows: mongo ? set.rows.map((row) => row.map(fromExtendedJson)) : set.rows,
  };
}

/** Les binaires et les longs textes sont abrégés comme dans les grilles. */
function encodeRows(node: ReportNode): ReportNode {
  const rows = toResultSet({ columns: [], rows: node.rows as RawValue[][], truncated: false }).rows;
  return { ...node, rows, groups: node.groups.map(encodeRows) };
}

export function reportRoutes(app: FastifyInstance, ctx: AppContext, { connection: accessible, open }: Connections) {
  /** Droits vérifiés sur chaque connexion, à chaque exécution. */
  async function authorize(user: StoredUser, sources: ReportSource[]) {
    const found = new Map<string, StoredConnection>();
    for (const { connectionId, name } of sources) {
      if (found.has(connectionId)) continue;
      try {
        found.set(connectionId, await accessible(connectionId, user));
      } catch (err) {
        if (err instanceof HttpError && err.code === 'not_found') throw new HttpError(404, 'report_source_missing', name);
        throw err;
      }
    }
    return found;
  }

  app.post('/api/reports/run', async (req, reply) => {
    const user = await requireUser(ctx, req);
    const { spec } = reportRunSchema.parse(req.body);
    const connections = await authorize(user, spec.sources);
    // Une seule base : gratuit. Au-delà, édition Pro.
    if (new Set(spec.sources.map((s) => JSON.stringify([s.connectionId, s.db]))).size > 1) {
      await requireFeature(ctx, 'reports-federation');
    }
    for (const connection of connections.values()) {
      const sources = spec.sources.filter((s) => s.connectionId === connection.id);
      await ctx.repo().addAudit({
        at: Date.now(), username: user.username, action: 'report', connection: connection.name,
        target: [...new Set(sources.map((s) => s.db))].join(', '),
        detail: `${spec.title ? `${spec.title} : ` : ''}${sources.map((s) => s.name).join(', ')}`.slice(0, 500),
      });
    }

    const signal = abortSignal(reply);
    const started = Date.now();
    const loaded = await Promise.all(
      spec.sources.map((source, index) => {
        const connection = connections.get(source.connectionId)!;
        const adapter = open(connection, { timeoutMs: TIMEOUT_MS, readOnly: true });
        return remote(() => loadSource(adapter, connection, spec, index, signal));
      }),
    );
    const result: ReportResult = { root: encodeRows(buildReport(loaded, spec)), durationMs: Date.now() - started };
    return result;
  });

  app.get('/api/reports', async (req) => {
    const user = await requireUser(ctx, req);
    return (await ctx.repo().listReports(user.id)).map(publicReport);
  });

  async function save(req: FastifyRequest, id: string) {
    const user = await requireUser(ctx, req);
    const { name, spec } = reportSaveSchema.parse(req.body);
    await authorize(user, spec.sources);
    const report: StoredReport = { id, userId: user.id, name, updatedAt: Date.now(), spec };
    await ctx.repo().saveReport(report);
    return publicReport(report);
  }

  app.post('/api/reports', (req) => save(req, randomUUID()));

  app.put<Id>('/api/reports/:id', async (req) => {
    const user = await requireUser(ctx, req);
    if (!(await ctx.repo().listReports(user.id)).some((r) => r.id === req.params.id)) throw new HttpError(404, 'not_found');
    return save(req, req.params.id);
  });

  app.delete<Id>('/api/reports/:id', async (req) => {
    const user = await requireUser(ctx, req);
    await ctx.repo().deleteReport(user.id, req.params.id);
    return { ok: true };
  });
}
