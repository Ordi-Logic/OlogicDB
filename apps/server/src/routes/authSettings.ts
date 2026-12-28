import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../audit';
import { requireUser } from '../auth';
import type { AppContext } from '../context';
import { HttpError } from '../errors';
import { ldapTest } from '../identity/ldap';
import { discover } from '../identity/oidc';
import { bindPassword, clientSecret, loadAuthSettings, mergeAuthSettings, toView } from '../identity/settings';

export function authSettingsRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get('/api/auth-settings', async (req) => {
    await requireUser(ctx, req, 'admin');
    return toView(await loadAuthSettings(ctx));
  });

  app.put('/api/auth-settings', async (req) => {
    const admin = await requireUser(ctx, req, 'admin');
    const next = mergeAuthSettings(ctx, req.body, await loadAuthSettings(ctx));
    await ctx.repo().saveSetting('auth', JSON.stringify(next));

    // Désactiver un fournisseur coupe aussitôt les sessions qu'il avait ouvertes.
    for (const user of await ctx.repo().listUsers()) {
      if (user.source !== 'local' && !next[user.source].enabled) await ctx.repo().deleteUserSessions(user.id);
    }
    const enabled = [next.ldap.enabled && 'ldap', next.oidc.enabled && 'oidc'].filter(Boolean).join(', ');
    await audit(ctx, admin.username, 'settings', 'authentication', `enabled: ${enabled || '-'}`);
    return toView(next);
  });

  /** Essaie la saisie en cours, sans l'enregistrer. */
  app.post('/api/auth-settings/test', async (req) => {
    await requireUser(ctx, req, 'admin');
    const { provider, username, settings } = z
      .object({ provider: z.enum(['ldap', 'oidc']), username: z.string().trim().max(200).default(''), settings: z.unknown() })
      .parse(req.body);
    const next = mergeAuthSettings(ctx, settings, await loadAuthSettings(ctx));
    if (!next[provider].enabled) throw new HttpError(400, 'invalid_input', `${provider}.enabled`);
    try {
      if (provider === 'ldap') return await ldapTest(next.ldap, bindPassword(ctx, next), username);
      const config = await discover(next.oidc, clientSecret(ctx, next));
      return { issuer: config.serverMetadata().issuer };
    } catch (err) {
      // Réservé aux administrateurs : le détail aide à corriger la configuration.
      const e = err as Error & { cause?: Error };
      throw new HttpError(422, 'provider_error', e.cause?.message ?? (e.message || e.name));
    }
  });
}
