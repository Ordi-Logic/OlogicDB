import type { FastifyInstance } from 'fastify';
import { setupSchema } from '@ologicdb/shared';
import { currentUser, newLocalUser, publicUser, startSession } from '../auth';
import type { AppContext } from '../context';
import { safeEqual } from '../crypto';
import { HttpError } from '../errors';
import { licenseInfo } from '../licensing/service';
import { openStore, writeBootstrap, DuplicateError } from '../store';

export function setupRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get('/api/status', { config: { public: true } }, async (req) => {
    const user = ctx.store ? await currentUser(ctx, req) : null;
    return { installed: !!ctx.store, user: user && publicUser(user), ...(user && { license: await licenseInfo(ctx) }) };
  });

  let installing = false;
  app.post('/api/setup', { config: { public: true, rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (ctx.store || installing) throw new HttpError(409, 'already_installed');
    const input = setupSchema.parse(req.body);
    if (!ctx.setupToken || !safeEqual(input.token.trim(), ctx.setupToken)) throw new HttpError(403, 'invalid_setup_token');

    installing = true;
    try {
      const store = await Promise.resolve()
        .then(() => openStore(ctx.env.dataDir, input.store))
        .catch((err: Error) => {
          throw new HttpError(400, 'store_unreachable', err.message);
        });
      const admin = await newLocalUser(input.admin.username, input.admin.password, 'admin', input.language);
      try {
        await store.createUser(admin);
        writeBootstrap(ctx.env.dataDir, ctx.vault, input.store);
      } catch (err) {
        await store.close();
        if (err instanceof DuplicateError) throw new HttpError(409, 'username_taken');
        throw err;
      }
      ctx.store = store;
      ctx.setupToken = null;
      ctx.checkin?.start();
      await startSession(ctx, req, reply, admin.id);
      return publicUser(admin);
    } finally {
      installing = false;
    }
  });
}
