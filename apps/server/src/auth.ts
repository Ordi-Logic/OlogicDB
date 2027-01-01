import { randomBytes, randomUUID } from 'node:crypto';
import argon2 from 'argon2';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Language, Role, User } from '@ologicdb/shared';
import type { AppContext } from './context';
import { sha256 } from './crypto';
import { HttpError } from './errors';
import type { StoredUser } from './store';

const COOKIE = 'ologicdb_session';
const SESSION_MS = 12 * 3600 * 1000;

export const publicUser = ({ passwordHash: _, externalId: __, ...user }: StoredUser): User => user;

export async function newLocalUser(username: string, password: string, role: Role, language: Language): Promise<StoredUser> {
  return {
    id: randomUUID(), username, role, source: 'local', disabled: false, language, theme: 'system',
    passwordHash: await argon2.hash(password),
  };
}

// Vérifié quand le compte n'existe pas, pour ne pas révéler son absence par le temps de réponse.
let dummy: Promise<string> | undefined;

export async function checkPassword(user: StoredUser | null, password: string): Promise<boolean> {
  const hash = user?.passwordHash ?? (await (dummy ??= argon2.hash(randomBytes(16).toString('hex'))));
  return (await argon2.verify(hash, password)) && !!user?.passwordHash && !user.disabled;
}

export async function startSession(ctx: AppContext, req: FastifyRequest, reply: FastifyReply, userId: string) {
  const token = randomBytes(32).toString('base64url');
  await ctx.repo().createSession({ tokenHash: sha256(token), userId, expiresAt: Date.now() + SESSION_MS });
  reply.setCookie(COOKIE, token, {
    path: '/', httpOnly: true, sameSite: 'lax', maxAge: SESSION_MS / 1000,
    secure: ctx.env.secureCookie || req.protocol === 'https',
  });
}

export async function endSession(ctx: AppContext, req: FastifyRequest, reply: FastifyReply) {
  const token = req.cookies[COOKIE];
  if (token) await ctx.repo().deleteSession(sha256(token));
  reply.clearCookie(COOKIE, { path: '/' });
}

export const sessionHash = (req: FastifyRequest) => sha256(req.cookies[COOKIE] ?? '');

/** Le compte n'est lu qu'une fois par requête : à l'arrivée, puis repris par la route. */
const found = new WeakMap<FastifyRequest, StoredUser>();

export async function currentUser(ctx: AppContext, req: FastifyRequest): Promise<StoredUser | null> {
  const known = found.get(req);
  if (known) return known;
  if (!req.cookies[COOKIE]) return null;
  const session = await ctx.repo().getSession(sessionHash(req));
  const user = session && (await ctx.repo().getUser(session.userId));
  if (!user || user.disabled) return null;
  found.set(req, user);
  return user;
}

export async function requireUser(ctx: AppContext, req: FastifyRequest, role?: 'admin'): Promise<StoredUser> {
  const user = await currentUser(ctx, req);
  if (!user) throw new HttpError(401, 'unauthenticated');
  if (role && user.role !== role) throw new HttpError(403, 'forbidden');
  return user;
}
