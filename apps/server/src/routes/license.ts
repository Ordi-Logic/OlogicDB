import type { FastifyInstance } from 'fastify';
import { licenseKeySchema, type LicenseView } from '@ologicdb/shared';
import { audit } from '../audit';
import { requireUser } from '../auth';
import type { AppContext } from '../context';
import { HttpError } from '../errors';
import { RELEASE_DATE } from '../licensing/release';
import { activateLicense, currentLicense, instanceId, licenseInfo, removeLicense } from '../licensing/service';

export function licenseRoutes(app: FastifyInstance, ctx: AppContext) {
  async function view(): Promise<LicenseView> {
    const [{ payload, state }, info, id, saved] = await Promise.all([
      currentLicense(ctx), licenseInfo(ctx), instanceId(ctx), ctx.repo().getSetting('checkin'),
    ]);
    return {
      ...info,
      state,
      licensedTo: payload?.licensedTo ?? null,
      expiresAt: payload?.expiresAt ?? null,
      supportUntil: payload?.supportUntil ?? null,
      releaseDate: RELEASE_DATE,
      instanceId: id,
      checkin: { enabled: !!ctx.checkin, last: saved ? (JSON.parse(saved) as NonNullable<LicenseView['checkin']['last']>) : null },
    };
  }
  const limited = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };

  app.get('/api/license', async (req) => {
    await requireUser(ctx, req, 'admin');
    return view();
  });

  app.put('/api/license', limited, async (req) => {
    const admin = await requireUser(ctx, req, 'admin');
    const payload = await activateLicense(ctx, licenseKeySchema.parse(req.body).key);
    await audit(ctx, admin.username, 'settings', 'license', `activated: ${payload.licenseId}`);
    return view();
  });

  app.delete('/api/license', async (req) => {
    const admin = await requireUser(ctx, req, 'admin');
    await removeLicense(ctx);
    await audit(ctx, admin.username, 'settings', 'license', 'removed');
    return view();
  });

  /** Envoi à la demande, pour recevoir sans attendre une clé attribuée en ligne. */
  app.post('/api/license/checkin', limited, async (req) => {
    await requireUser(ctx, req, 'admin');
    if (!ctx.checkin) throw new HttpError(400, 'unsupported_operation');
    await ctx.checkin.send();
    return view();
  });
}
