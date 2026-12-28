import argon2 from 'argon2';
import type { FastifyInstance } from 'fastify';
import { loginSchema, passwordChangeSchema, preferencesSchema } from '@ologicdb/shared';
import { checkPassword, endSession, publicUser, requireUser, sessionHash, startSession } from '../auth';
import type { AppContext } from '../context';
import { HttpError } from '../errors';

export function authRoutes(app: FastifyInstance, ctx: AppContext) {
  const limited = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };

  app.post('/api/auth/login', limited, async (req, reply) => {
    const { username, password } = loginSchema.parse(req.body);
    const user = await ctx.repo().findUser(username);
    if (!(await checkPassword(user, password))) throw new HttpError(401, 'invalid_credentials');
    await startSession(ctx, req, reply, user!.id);
    return publicUser(user!);
  });

  app.post('/api/auth/logout', async (req, reply) => {
    await endSession(ctx, req, reply);
    return { ok: true };
  });

  app.patch('/api/me/preferences', async (req) => {
    const user = await requireUser(ctx, req);
    const updated = { ...user, ...preferencesSchema.parse(req.body) };
    await ctx.repo().updateUser(updated);
    return publicUser(updated);
  });

  app.post('/api/me/password', limited, async (req) => {
    const user = await requireUser(ctx, req);
    const { current, next } = passwordChangeSchema.parse(req.body);
    if (!(await checkPassword(user, current))) throw new HttpError(400, 'wrong_password');
    await ctx.repo().updateUser({ ...user, passwordHash: await argon2.hash(next) });
    await ctx.repo().deleteUserSessions(user.id, sessionHash(req));
    return { ok: true };
  });
}
