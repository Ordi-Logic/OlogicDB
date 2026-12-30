// Annonce de l'installation à OlogicLicensing, qui peut répondre par une clé de licence.
// Un échec est sans effet : les droits ne dépendent que de la clé enregistrée.
import os from 'node:os';
import pkg from '../../package.json';
import { audit } from '../audit';
import type { AppContext } from '../context';
import { readKey, MAX_KEY_LENGTH } from './format';
import { activateLicense, currentLicense, instanceId } from './service';

/** Hôte fixe : la clé de licence n'est envoyée nulle part ailleurs. */
export const CHECKIN_URL = 'https://licensing.ordilogic.ca/api/v1/instances/checkin';
export const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000];
const EVERY_MS = 24 * 3600_000;
const TIMEOUT_MS = 10_000;

async function payload(ctx: AppContext) {
  const [users, connections, license] = await Promise.all([ctx.repo().listUsers(), ctx.repo().listConnections(), currentLicense(ctx)]);
  const cpus = os.cpus();
  return {
    schema: 1,
    product: 'ologicdb',
    instanceId: await instanceId(ctx),
    version: pkg.version,
    installType: ctx.env.installType,
    hardware: { cpuModel: cpus[0]?.model.trim() ?? null, cpuCount: cpus.length, memoryBytes: os.totalmem(), platform: os.platform(), arch: os.arch() },
    license: license.key
      ? { key: license.key, licenseId: license.payload?.licenseId ?? null, tier: license.payload?.tier ?? null, state: license.state, expiresAt: license.payload?.expiresAt ?? null }
      : null,
    usage: { users: users.length, connections: connections.length, engines: [...new Set(connections.map((c) => c.engine))].sort() },
  };
}

/** Applique la clé reçue si elle est valable et plus récente que la clé en place. */
async function receive(ctx: AppContext, key: unknown) {
  if (typeof key !== 'string' || key.length > MAX_KEY_LENGTH) return;
  const next = readKey(key, ctx.licenseKey);
  const current = await currentLicense(ctx);
  if (!next || key.trim() === current.key) return;
  if (current.payload && Date.parse(next.issuedAt) <= Date.parse(current.payload.issuedAt)) return;
  try {
    await activateLicense(ctx, key);
  } catch {
    return; // Expirée ou sans droit sur cette version : la clé en place reste.
  }
  await audit(ctx, 'licensing', 'settings', 'license', `received: ${next.licenseId}`);
}

export interface CheckinOptions {
  url?: string;
  retryDelaysMs?: number[];
}

export function createCheckin(ctx: AppContext, { url = CHECKIN_URL, retryDelaysMs = RETRY_DELAYS_MS }: CheckinOptions = {}) {
  const stopped = new AbortController();
  let retry: NodeJS.Timeout | undefined;
  let daily: NodeJS.Timeout | undefined;

  /** Une tentative ; retourne `OK` ou un code générique, jamais le message d'erreur. */
  async function send(): Promise<string> {
    let result: string;
    try {
      const res = await fetch(url, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(await payload(ctx)),
        redirect: 'error', signal: AbortSignal.any([stopped.signal, AbortSignal.timeout(TIMEOUT_MS)]),
      });
      result = res.ok ? 'OK' : `HTTP_${res.status}`;
      if (res.status === 200) {
        const body = (await res.json().catch(() => null)) as { license?: unknown } | null;
        await receive(ctx, body?.license);
      } else await res.body?.cancel();
    } catch (err) {
      result = (err as Error).name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK';
    }
    if (!stopped.signal.aborted) await ctx.store?.saveSetting('checkin', JSON.stringify({ at: Date.now(), result })).catch(() => {});
    return result;
  }

  async function attempt(n: number) {
    clearTimeout(retry);
    if (!ctx.store || stopped.signal.aborted) return;
    if ((await send()) === 'OK' || n >= retryDelaysMs.length || stopped.signal.aborted) return;
    retry = setTimeout(() => void attempt(n + 1).catch(() => {}), retryDelaysMs[n]).unref();
  }

  const run = () => attempt(0).catch(() => {});

  return {
    /** Envoi immédiat, sans reprise. */
    send,
    /** Au démarrage (ou après l'installation), puis une fois par jour. N'attend rien. */
    start() {
      clearInterval(daily);
      daily = setInterval(() => void run(), EVERY_MS).unref();
      void run();
    },
    stop() {
      stopped.abort();
      clearTimeout(retry);
      clearInterval(daily);
    },
  };
}
export type Checkin = ReturnType<typeof createCheckin>;
