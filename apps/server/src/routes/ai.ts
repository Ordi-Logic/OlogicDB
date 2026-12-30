import type { FastifyInstance, FastifyRequest } from 'fastify';
import { assistantSchema, type AiSuggestion } from '@ologicdb/shared';
import { buildPrompt } from '../ai/prompt';
import { AiError, askModel } from '../ai/providers';
import { apiKey, loadAiSettings, mergeAiSettings, toAiView, type StoredAiSettings } from '../ai/settings';
import { audit } from '../audit';
import { requireUser } from '../auth';
import type { AppContext } from '../context';
import { HttpError } from '../errors';
import { requireFeature } from '../licensing/service';
import { remote } from '../remote';
import { canQuery } from './connections';
import type { Connections } from './data';
import { abortSignal } from './query';

type Id = { Params: { id: string } };

/** Chaque demande peut être facturée par le fournisseur. */
const limited = { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } };

export function aiSettingsRoutes(app: FastifyInstance, ctx: AppContext) {
  const ask = (settings: StoredAiSettings, system: string, message: string, signal: AbortSignal) =>
    askModel({ ...settings, apiKey: apiKey(ctx, settings) }, system, message, signal);

  app.get('/api/ai-settings', async (req) => {
    await requireUser(ctx, req, 'admin');
    return toAiView(await loadAiSettings(ctx));
  });

  app.put('/api/ai-settings', async (req) => {
    const admin = await requireUser(ctx, req, 'admin');
    const previous = await loadAiSettings(ctx);
    const next = mergeAiSettings(ctx, req.body, previous);
    if (next.enabled && !previous.enabled) await requireFeature(ctx, 'ai-assistant');
    await ctx.repo().saveSetting('ai', JSON.stringify(next));
    await audit(ctx, admin.username, 'settings', 'assistant', next.enabled ? `enabled: ${next.provider}, ${next.model}` : 'disabled');
    return toAiView(next);
  });

  /** Essaie la saisie en cours, sans l'enregistrer. */
  app.post('/api/ai-settings/test', limited, async (req, reply) => {
    await requireUser(ctx, req, 'admin');
    await requireFeature(ctx, 'ai-assistant');
    const next = mergeAiSettings(ctx, req.body, await loadAiSettings(ctx));
    if (!next.enabled) throw new HttpError(400, 'invalid_input', 'enabled');
    try {
      await ask(next, 'Answer with a JSON object with two string properties: "query" set to "SELECT 1", and "explanation".', 'Connection test.', abortSignal(reply));
      return { ok: true };
    } catch (err) {
      // Réservé aux administrateurs : le détail aide à corriger la configuration.
      throw new HttpError(422, 'ai_failed', (err as AiError).message);
    }
  });
}

export function assistantRoutes(app: FastifyInstance, ctx: AppContext, { authorized, open }: Connections) {
  const BASE = '/api/connections/:id/assistant';

  async function prepare(req: FastifyRequest<Id>) {
    const user = await requireUser(ctx, req);
    await requireFeature(ctx, 'ai-assistant');
    const connection = await authorized(req, user);
    if (!canQuery(user, connection)) throw new HttpError(403, 'query_forbidden');
    const settings = await loadAiSettings(ctx);
    if (!settings.enabled || !connection.ai) throw new HttpError(403, 'ai_disabled');
    const { db, question } = assistantSchema.parse(req.body);
    const adapter = open(connection, { readOnly: user.role === 'reader' });
    const tables = await remote(() => adapter.listColumns(db, { sampleFields: true }));
    const prompt = buildPrompt(connection.engine, db, tables, question, user.language);
    return { user, connection, settings, db, question, prompt };
  }

  /** Ce qui serait envoyé, mot pour mot, sans rien envoyer. */
  app.post<Id>(`${BASE}/preview`, async (req) => (await prepare(req)).prompt);

  app.post<Id>(BASE, limited, async (req, reply): Promise<AiSuggestion> => {
    const { user, connection, settings, db, question, prompt } = await prepare(req);
    await ctx.repo().addAudit({ at: Date.now(), username: user.username, action: 'ai', connection: connection.name, target: db, detail: question.slice(0, 500) });
    try {
      const answer = await askModel({ ...settings, apiKey: apiKey(ctx, settings) }, prompt.system, prompt.message, abortSignal(reply));
      return { ...answer, partial: prompt.partial };
    } catch (err) {
      if ((err as AiError).refused) throw new HttpError(422, 'ai_refused');
      // Le détail peut révéler la configuration : journaux du serveur seulement.
      req.log.warn({ detail: (err as Error).message }, 'assistant failed');
      throw new HttpError(422, 'ai_failed');
    }
  });
}
