import argon2 from 'argon2';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { loginSchema, OIDC_CALLBACK_PATH, passwordChangeSchema, preferencesSchema, type AuthProviders, type Language } from '@ologicdb/shared';
import { audit } from '../audit';
import { checkPassword, endSession, publicUser, requireUser, sessionHash, startSession } from '../auth';
import type { AppContext } from '../context';
import { HttpError } from '../errors';
import { ldapAuthenticate } from '../identity/ldap';
import { oidcFinish, oidcStart, type OidcFlow } from '../identity/oidc';
import { provision } from '../identity/provision';
import { hasFeature } from '../licensing/service';
import { bindPassword, clientSecret, loadAuthSettings } from '../identity/settings';
import { DuplicateError, usernameKey, type StoredUser } from '../store';

const FLOW_COOKIE = 'ologicdb_oidc';
const FLOW_PATH = '/api/auth/oidc';

const language = (req: FastifyRequest): Language => (/^fr\b/i.test(req.headers['accept-language'] ?? '') ? 'fr' : 'en');

/** Mot de passe local, ou annuaire LDAP pour les autres identifiants. null : refusé. */
async function authenticate(ctx: AppContext, req: FastifyRequest, username: string, password: string): Promise<StoredUser | null> {
  const existing = await ctx.repo().findUser(username);
  const settings = await loadAuthSettings(ctx);
  // Un nom de compte local n'est jamais envoyé à l'annuaire.
  if (existing?.source === 'local' || !settings.ldap.enabled || !(await hasFeature(ctx, 'external-auth'))) {
    return (await checkPassword(existing, password)) ? existing : null;
  }
  const identity = await ldapAuthenticate(settings.ldap, bindPassword(ctx, settings), username, password).catch((err: Error) => {
    req.log.error(err, 'LDAP');
    throw new HttpError(503, 'directory_unavailable');
  });
  if (!identity) return null;
  return provision(ctx, { source: 'ldap', externalId: identity.id, username, groups: identity.groups }, settings.ldap, language(req));
}

/**
 * Échecs par nom de compte : la limite par adresse ne voit pas un essai réparti sur plusieurs.
 * Large et de courte durée, pour qu'un tiers ne puisse pas bloquer un compte à bon compte.
 */
function accountLimit(max = 30, windowMs = 15 * 60_000) {
  const failures = new Map<string, { count: number; until: number }>();
  const current = (name: string) => {
    const entry = failures.get(name);
    return entry && entry.until > Date.now() ? entry : undefined;
  };
  return {
    blocked: (name: string) => (current(name)?.count ?? 0) >= max,
    failed(name: string) {
      // Des noms au hasard ne doivent pas faire grossir la mémoire sans fin.
      if (failures.size >= 10_000) for (const [key, e] of failures) if (e.until <= Date.now() || failures.size >= 10_000) failures.delete(key);
      const entry = current(name) ?? { count: 0, until: Date.now() + windowMs };
      entry.count++;
      failures.set(name, entry);
    },
    succeeded: (name: string) => void failures.delete(name),
  };
}

export function authRoutes(app: FastifyInstance, ctx: AppContext) {
  const accounts = accountLimit();
  const limited = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };
  const open = { config: { public: true } };
  const signIn = { config: { public: true, rateLimit: { max: 10, timeWindow: '1 minute' } } };
  const browser = { config: { public: true, rateLimit: { max: 30, timeWindow: '1 minute' } } };

  app.get('/api/auth/providers', open, async (): Promise<AuthProviders> => {
    const { ldap, oidc } = await loadAuthSettings(ctx);
    if (!(await hasFeature(ctx, 'external-auth'))) return { ldap: false, oidc: null };
    return { ldap: ldap.enabled, oidc: oidc.enabled ? { label: oidc.label } : null };
  });

  app.post('/api/auth/login', signIn, async (req, reply) => {
    const { username, password } = loginSchema.parse(req.body);
    const account = usernameKey(username);
    if (accounts.blocked(account)) throw new HttpError(429, 'too_many_requests');
    let user: StoredUser | null = null;
    let reason = 'invalid_credentials';
    try {
      user = await authenticate(ctx, req, username, password);
    } catch (err) {
      reason = err instanceof HttpError ? err.code : err instanceof DuplicateError ? 'username_taken' : 'internal';
      // Un compte désactivé ne se distingue pas d'un mauvais mot de passe.
      if (reason !== 'account_disabled') throw err;
    } finally {
      if (!user) await audit(ctx, username.slice(0, 64), 'login_failed', reason, req.ip);
    }
    if (!user) {
      accounts.failed(account);
      throw new HttpError(401, 'invalid_credentials');
    }
    accounts.succeeded(account);
    await startSession(ctx, req, reply, user.id);
    await audit(ctx, user.username, 'login', user.source, req.ip);
    return publicUser(user);
  });

  app.get(`${FLOW_PATH}/start`, browser, async (req, reply) => {
    const settings = await loadAuthSettings(ctx);
    if (!settings.oidc.enabled || !(await hasFeature(ctx, 'external-auth'))) return reply.redirect('/');
    try {
      const { url, flow } = await oidcStart(settings.oidc, clientSecret(ctx, settings));
      reply.setCookie(FLOW_COOKIE, ctx.vault.encrypt(JSON.stringify(flow), FLOW_COOKIE), {
        path: FLOW_PATH, httpOnly: true, sameSite: 'lax', maxAge: 600, secure: settings.oidc.publicUrl.startsWith('https:'),
      });
      return reply.redirect(url);
    } catch (err) {
      req.log.error(err, 'OIDC');
      return reply.redirect('/?sso_error=sso_failed');
    }
  });

  /** Retour du fournisseur : toute erreur ramène à l'écran de connexion avec son code. */
  async function callback(req: FastifyRequest, reply: FastifyReply) {
    const sealed = req.cookies[FLOW_COOKIE];
    reply.clearCookie(FLOW_COOKIE, { path: FLOW_PATH });
    let name = '';
    try {
      const settings = await loadAuthSettings(ctx);
      if (!settings.oidc.enabled || !sealed || !(await hasFeature(ctx, 'external-auth'))) throw new HttpError(400, 'sso_failed');
      const flow = JSON.parse(ctx.vault.decrypt(sealed, FLOW_COOKIE)) as OidcFlow;
      if (flow.expiresAt < Date.now()) throw new HttpError(400, 'sso_failed');
      const query = req.url.slice(req.url.indexOf('?'));
      const identity = await oidcFinish(settings.oidc, clientSecret(ctx, settings), flow, query);
      name = identity.username;
      const user = await provision(
        ctx, { source: 'oidc', externalId: identity.subject, username: identity.username, groups: identity.groups }, settings.oidc, language(req),
      );
      await startSession(ctx, req, reply, user.id);
      await audit(ctx, user.username, 'login', 'oidc', req.ip);
      return reply.redirect('/');
    } catch (err) {
      const code = err instanceof HttpError ? err.code : err instanceof DuplicateError ? 'username_taken' : 'sso_failed';
      if (code === 'sso_failed') req.log.error(err, 'OIDC');
      await audit(ctx, name.slice(0, 64), 'login_failed', code, req.ip);
      return reply.redirect(`/?sso_error=${code}`);
    }
  }
  app.get(OIDC_CALLBACK_PATH, browser, callback);

  app.post('/api/auth/logout', open, async (req, reply) => {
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
    if (user.source !== 'local') throw new HttpError(400, 'external_account');
    if (!(await checkPassword(user, current))) throw new HttpError(400, 'wrong_password');
    await ctx.repo().updateUser({ ...user, passwordHash: await argon2.hash(next) });
    await ctx.repo().deleteUserSessions(user.id, sessionHash(req));
    await audit(ctx, user.username, 'user', user.username, 'password');
    return { ok: true };
  });
}
