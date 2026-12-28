import argon2 from 'argon2';
import type { FastifyInstance } from 'fastify';
import { userCreateSchema, userUpdateSchema } from '@ologicdb/shared';
import { newLocalUser, publicUser, requireUser } from '../auth';
import type { AppContext } from '../context';
import { HttpError } from '../errors';

export function userRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get('/api/users', async (req) => {
    await requireUser(ctx, req, 'admin');
    return (await ctx.repo().listUsers()).map(publicUser);
  });

  app.post('/api/users', async (req) => {
    const admin = await requireUser(ctx, req, 'admin');
    const { username, password, role } = userCreateSchema.parse(req.body);
    const user = await newLocalUser(username, password, role, admin.language);
    await ctx.repo().createUser(user);
    return publicUser(user);
  });

  // Un administrateur ne peut ni se rétrograder, ni se désactiver, ni se supprimer :
  // il reste ainsi toujours au moins un administrateur actif.
  app.patch<{ Params: { id: string } }>('/api/users/:id', async (req) => {
    const admin = await requireUser(ctx, req, 'admin');
    const patch = userUpdateSchema.parse(req.body);
    const user = await ctx.repo().getUser(req.params.id);
    if (!user) throw new HttpError(404, 'not_found');
    if (user.id === admin.id && (patch.disabled || (patch.role && patch.role !== 'admin'))) throw new HttpError(400, 'cannot_modify_self');
    if (patch.password && user.source !== 'local') throw new HttpError(400, 'external_account');

    const { password, ...rest } = patch;
    const updated = { ...user, ...rest, ...(password ? { passwordHash: await argon2.hash(password) } : {}) };
    await ctx.repo().updateUser(updated);
    if (password || patch.disabled) await ctx.repo().deleteUserSessions(user.id);
    return publicUser(updated);
  });

  app.delete<{ Params: { id: string } }>('/api/users/:id', async (req) => {
    const admin = await requireUser(ctx, req, 'admin');
    if (req.params.id === admin.id) throw new HttpError(400, 'cannot_modify_self');
    await ctx.repo().deleteUser(req.params.id);
    return { ok: true };
  });
}
