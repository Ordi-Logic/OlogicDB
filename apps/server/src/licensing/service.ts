// Édition en cours (Community ou Pro), déduite de la clé enregistrée. Rien n'est mis en cache :
// plusieurs serveurs peuvent partager la même configuration MongoDB.
import { randomUUID } from 'node:crypto';
import { PRO_FEATURES, type LicenseFeature, type LicenseInfo, type LicenseState } from '@ologicdb/shared';
import type { AppContext } from '../context';
import { HttpError } from '../errors';
import { readKey, type Payload } from './format';
import { RELEASE_DATE } from './release';

const DAY = 86_400_000;
export const GRACE_DAYS = 14;

export function licenseState(payload: Payload | null, releaseDate = RELEASE_DATE, now = Date.now()): LicenseState {
  if (!payload || payload.tier !== 'pro') return 'community';
  if (payload.supportUntil && Date.parse(payload.supportUntil) < Date.parse(releaseDate)) return 'outdated';
  if (!payload.expiresAt) return 'active';
  const expiry = Date.parse(payload.expiresAt);
  if (now < expiry) return 'active';
  return now < expiry + GRACE_DAYS * DAY ? 'grace' : 'expired';
}

const entitled = (state: LicenseState) => state === 'active' || state === 'grace';

export async function currentLicense(ctx: AppContext) {
  const key = (await ctx.store?.getSetting('license')) || null;
  const payload = key ? readKey(key, ctx.licenseKey) : null;
  const state = licenseState(payload);
  return { key, payload, state };
}

export async function licenseInfo(ctx: AppContext): Promise<LicenseInfo> {
  const { state } = await currentLicense(ctx);
  return entitled(state) ? { edition: 'pro', features: [...PRO_FEATURES] } : { edition: 'community', features: [] };
}

export const hasFeature = async (ctx: AppContext, feature: LicenseFeature) => (await licenseInfo(ctx)).features.includes(feature);

export async function requireFeature(ctx: AppContext, feature: LicenseFeature) {
  if (!(await hasFeature(ctx, feature))) throw new HttpError(402, 'license_required');
}

/** Enregistre une clé après vérification ; une clé qui n'ouvrirait aucun droit est refusée. */
export async function activateLicense(ctx: AppContext, key: string) {
  const payload = readKey(key, ctx.licenseKey);
  const state = licenseState(payload);
  if (state === 'expired') throw new HttpError(400, 'license_expired');
  if (state === 'outdated') throw new HttpError(400, 'license_outdated');
  if (!payload || state === 'community') throw new HttpError(400, 'license_invalid');
  await ctx.repo().saveSetting('license', key.trim());
  return payload;
}

export async function removeLicense(ctx: AppContext) {
  await ctx.repo().saveSetting('license', '');
  // Sans licence, les comptes de l'annuaire et du SSO ne se connectent plus : leurs sessions s'arrêtent aussi.
  for (const user of await ctx.repo().listUsers()) {
    if (user.source !== 'local') await ctx.repo().deleteUserSessions(user.id);
  }
}

/** Identifiant de cette installation, créé à la première demande. */
export async function instanceId(ctx: AppContext) {
  const saved = await ctx.repo().getSetting('instance');
  if (saved) return saved;
  const id = randomUUID();
  await ctx.repo().saveSetting('instance', id);
  return id;
}
