import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import type { AiSettings } from '@ologicdb/shared';

export type ModelConfig = AiSettings & { apiKey: string };
export interface Answer {
  query: string;
  explanation: string;
}

/** `refused` : le modèle a décliné ; toute autre panne porte un détail pour les journaux et le test. */
export class AiError extends Error {
  constructor(message: string, public refused = false) {
    super(message);
  }
}

const TIMEOUT_MS = 120_000;
const SCHEMA = {
  type: 'object',
  properties: { query: { type: 'string' }, explanation: { type: 'string' } },
  required: ['query', 'explanation'],
  additionalProperties: false,
};

const reply = z.object({
  // Les modèles locaux renvoient parfois la requête MongoDB comme un objet.
  query: z.union([z.string(), z.record(z.string(), z.unknown()).transform((q) => JSON.stringify(q, null, 2))]),
  explanation: z.string().default(''),
});

function parse(text: string): Answer {
  // Sans sortie structurée, la réponse peut être entourée de texte, de balises ``` ou d'un raisonnement.
  const body = text.replace(/<think>[\s\S]*?<\/think>/g, '');
  const json = body.slice(body.indexOf('{'), body.lastIndexOf('}') + 1);
  try {
    return reply.parse(JSON.parse(json));
  } catch {
    throw new AiError('the answer is not the expected JSON object');
  }
}

async function askAnthropic(config: ModelConfig, system: string, message: string, signal: AbortSignal): Promise<Answer> {
  // Identifiants et adresse explicites : rien n'est repris de l'environnement du serveur.
  const client = new Anthropic({
    apiKey: config.apiKey,
    authToken: null,
    baseURL: config.baseUrl || 'https://api.anthropic.com',
    maxRetries: 1,
    timeout: TIMEOUT_MS,
  });
  // Les modèles plus anciens ou plus petits refusent ces deux paramètres.
  const effort = /^claude-(opus-5|sonnet-5|haiku-5|fable-5)(-|$)/.test(config.model);
  const fallback = /^claude-(opus-5|sonnet-5-[56]|fable-5)(-|$)/.test(config.model);
  const response = await client.beta.messages.create(
    {
      model: config.model,
      max_tokens: 16000,
      system,
      messages: [{ role: 'user', content: message }],
      output_config: { ...(effort ? { effort: 'medium' as const } : {}), format: { type: 'json_schema', schema: SCHEMA } },
      // En cas de refus des filtres de sécurité, l'API confie la demande à un autre modèle.
      ...(fallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
    },
    { signal },
  );
  if (response.stop_reason === 'refusal') throw new AiError('the model declined the request', true);
  if (response.stop_reason !== 'end_turn') throw new AiError(`incomplete answer (${response.stop_reason})`);
  // Après un relais, seul le texte du modèle de repli compte.
  const start = response.content.map((b) => b.type).lastIndexOf('fallback') + 1;
  return parse(response.content.slice(start).map((b) => (b.type === 'text' ? b.text : '')).join(''));
}

const completion = z.object({
  choices: z.array(z.object({ finish_reason: z.string().nullish(), message: z.object({ content: z.string().nullish() }) })).min(1),
});

async function askOpenAi(config: ModelConfig, system: string, message: string, signal: AbortSignal): Promise<Answer> {
  const res = await fetch(`${config.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
    method: 'POST',
    // Une redirection enverrait la clé et le schéma ailleurs.
    redirect: 'error',
    headers: { 'content-type': 'application/json', ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}) },
    body: JSON.stringify({
      model: config.model,
      messages: [{ role: 'system', content: system }, { role: 'user', content: message }],
    }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
  });
  if (!res.ok) throw new AiError(`${res.status} ${(await res.text()).slice(0, 500)}`);
  const choice = completion.parse(await res.json()).choices[0]!;
  if (choice.finish_reason === 'length') throw new AiError('incomplete answer (length)');
  return parse(choice.message.content ?? '');
}

export async function askModel(config: ModelConfig, system: string, message: string, signal: AbortSignal): Promise<Answer> {
  try {
    const ask = config.provider === 'anthropic' ? askAnthropic : askOpenAi;
    return await ask(config, system, message, signal);
  } catch (err) {
    if (err instanceof AiError) throw err;
    const e = err as Error & { cause?: Error };
    throw new AiError(e.cause?.message ? `${e.message}: ${e.cause.message}` : e.message);
  }
}
