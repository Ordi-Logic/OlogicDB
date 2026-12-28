import argon2 from 'argon2';
import type { FastifyInstance } from 'fastify';
import { userCreateSchema, userUpdateSchema } from '@ologicdb/shared';
import { audit } from '../audit';
import { newLocalUser, publicUser, requireUser } from '../auth';
import type { AppContext } from '../context';
import { HttpError } from '../errors';
import type { StoredUser } from '../store';

export function userRoutes(app: FastifyInstance, ctx: AppContext) {
  /** Sans administrateur local, une panne de l'annuaire ou du SSO fermerait l'application à tous. */
  async function keepLocalAdmin(leaving: StoredUser) {
    const local = (u: StoredUser) => u.source === 'local' && u.role === 'admin' && !u.disabled;
    if (local(leaving) && !(await ctx.repo().listUsers()).some((u) => u.id !== leaving.id && local(u))) {
      throw new HttpError(400, 'last_local_admin');
    }
  }

  app.get('/api/users', async (req) => {
    await requireUser(ctx, req, 'admin');
    return (await ctx.repo().listUsers()).map(publicUser);
  });

  app.post('/api/users', async (req) => {
    const admin = await requireUser(ctx, req, 'admin');
    const { username, password, role } = userCreateSchema.parse(req.body);
    const user = await newLocalUser(username, password, role, admin.language);
    await ctx.repo().createUser(user);
    await audit(ctx, admin.username, 'user', user.username, `create, role=${role}`);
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

    if (patch.disabled || (patch.role && patch.role !== 'admin')) await keepLocalAdmin(user);

    const { password, ...rest } = patch;
    const updated = { ...user, ...rest, ...(password ? { passwordHash: await argon2.hash(password) } : {}) };
    await ctx.repo().updateUser(updated);
    if (password || patch.disabled) await ctx.repo().deleteUserSessions(user.id);
    const changes = [...Object.entries(rest).map(([k, v]) => `${k}=${v}`), ...(password ? ['password'] : [])];
    await audit(ctx, admin.username, 'user', user.username, changes.join(', '));
    return publicUser(updated);
  });

  app.delete<{ Params: { id: string } }>('/api/users/:id', async (req) => {
    const admin = await requireUser(ctx, req, 'admin');
    if (req.params.id === admin.id) throw new HttpError(400, 'cannot_modify_self');
    const user = await ctx.repo().getUser(req.params.id);
    if (!user) return { ok: true };
    await keepLocalAdmin(user);
    await ctx.repo().deleteUser(user.id);
    await audit(ctx, admin.username, 'user', user.username, 'delete');
    return { ok: true };
  });
}
