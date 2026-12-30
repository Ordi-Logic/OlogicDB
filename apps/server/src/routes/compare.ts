import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { diffScript } from '@ologicdb/drivers';
import { compareSchemas, type Engine, type SchemaComparison } from '@ologicdb/shared';
import { requireUser } from '../auth';
import type { AppContext } from '../context';
import { HttpError } from '../errors';
import { requireFeature } from '../licensing/service';
import { remote } from '../remote';
import type { Connections } from './data';

const side = z.string().min(1).max(200);
const compareSchema = z.object({ source: side, sourceDb: side, target: side, targetDb: side });

const family = (engine: Engine) => (engine === 'mariadb' ? 'mysql' : engine);

/** Comparaison de la structure de deux bases SQL : lecture seule, ouverte à qui a les deux connexions. */
export function compareRoutes(app: FastifyInstance, ctx: AppContext, { connection, open }: Connections) {
  app.get('/api/compare', async (req): Promise<SchemaComparison> => {
    const user = await requireUser(ctx, req);
    await requireFeature(ctx, 'schema-tools');
    const query = compareSchema.parse(req.query);
    const sides = await Promise.all([query.source, query.target].map((id) => connection(id, user)));
    const [from, to] = sides.map((c) => open(c, { timeoutMs: 60_000 }));
    const engine = sides[1]!.engine;
    if (engine === 'mongodb' || family(sides[0]!.engine) !== family(engine)) throw new HttpError(400, 'engines_differ');
    const [source, target] = await remote(() => Promise.all([from!.schema!(query.sourceDb), to!.schema!(query.targetDb)]));
    const differences = compareSchemas(engine, source, target);
    return {
      differences: differences.map(({ object: _, ...d }) => d),
      script: diffScript(engine, differences, user.language),
      truncated: source.truncated || target.truncated,
    };
  });
}
