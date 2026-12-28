import { aiSettingsSchema, type AiSettings, type AiSettingsView } from '@ologicdb/shared';
import type { AppContext } from '../context';
import { HttpError } from '../errors';

export type StoredAiSettings = AiSettings & { apiKeyEnc: string | null };

const CONTEXT = 'ai';

export async function loadAiSettings(ctx: AppContext): Promise<StoredAiSettings> {
  const raw = await ctx.repo().getSetting('ai');
  if (raw) return JSON.parse(raw) as StoredAiSettings;
  return { ...aiSettingsSchema.parse({}), apiKeyEnc: null };
}

export const apiKey = (ctx: AppContext, s: StoredAiSettings) => (s.apiKeyEnc ? ctx.vault.decrypt(s.apiKeyEnc, CONTEXT) : '');

export const toAiView = ({ apiKeyEnc, ...s }: StoredAiSettings): AiSettingsView => ({ ...s, hasApiKey: !!apiKeyEnc });

export function mergeAiSettings(ctx: AppContext, body: unknown, previous: StoredAiSettings): StoredAiSettings {
  const { apiKey: given, ...next } = aiSettingsSchema.parse(body);
  let apiKeyEnc = previous.apiKeyEnc;
  if (given !== undefined) apiKeyEnc = given ? ctx.vault.encrypt(given, CONTEXT) : null;
  // Sans cela, changer d'adresse enverrait la clé enregistrée à un autre serveur.
  else if (apiKeyEnc && (next.provider !== previous.provider || next.baseUrl !== previous.baseUrl)) {
    throw new HttpError(400, 'api_key_required');
  }
  if (next.enabled && next.provider === 'anthropic' && !apiKeyEnc) throw new HttpError(400, 'api_key_required');
  return { ...next, apiKeyEnc };
}
