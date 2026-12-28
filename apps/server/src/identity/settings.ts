import { authSettingsSchema, type AuthSettingsView, type LdapSettings, type OidcSettings } from '@ologicdb/shared';
import type { AppContext } from '../context';
import { HttpError } from '../errors';

export interface StoredAuthSettings {
  ldap: LdapSettings & { bindPasswordEnc: string | null };
  oidc: OidcSettings & { clientSecretEnc: string | null };
}

const LDAP_CONTEXT = 'auth:ldap';
const OIDC_CONTEXT = 'auth:oidc';

export async function loadAuthSettings(ctx: AppContext): Promise<StoredAuthSettings> {
  const raw = await ctx.repo().getSetting('auth');
  if (raw) return JSON.parse(raw) as StoredAuthSettings;
  const { ldap, oidc } = authSettingsSchema.parse({ ldap: {}, oidc: {} });
  return { ldap: { ...ldap, bindPasswordEnc: null }, oidc: { ...oidc, clientSecretEnc: null } };
}

export const bindPassword = (ctx: AppContext, s: StoredAuthSettings) =>
  s.ldap.bindPasswordEnc ? ctx.vault.decrypt(s.ldap.bindPasswordEnc, LDAP_CONTEXT) : '';
export const clientSecret = (ctx: AppContext, s: StoredAuthSettings) =>
  s.oidc.clientSecretEnc ? ctx.vault.decrypt(s.oidc.clientSecretEnc, OIDC_CONTEXT) : '';

export const toView = ({ ldap: { bindPasswordEnc, ...ldap }, oidc: { clientSecretEnc, ...oidc } }: StoredAuthSettings): AuthSettingsView => ({
  ldap: { ...ldap, hasBindPassword: !!bindPasswordEnc },
  oidc: { ...oidc, hasClientSecret: !!clientSecretEnc },
});

/** Construit les réglages à enregistrer en conservant les secrets quand c'est sûr. */
export function mergeAuthSettings(ctx: AppContext, body: unknown, previous: StoredAuthSettings): StoredAuthSettings {
  const {
    ldap: { bindPassword: newBind, ...ldap },
    oidc: { clientSecret: newSecret, ...oidc },
  } = authSettingsSchema.parse(body);

  // Sans cela, changer le serveur enverrait le secret enregistré à un autre.
  function secret<T>(given: string | undefined, kept: string | null, next: T, old: T, target: (keyof T)[], context: string) {
    if (given !== undefined) return given ? ctx.vault.encrypt(given, context) : null;
    if (kept && target.some((k) => next[k] !== old[k])) throw new HttpError(400, 'password_required');
    return kept;
  }

  return {
    ldap: {
      ...ldap,
      bindPasswordEnc: secret<LdapSettings>(newBind, previous.ldap.bindPasswordEnc, ldap, previous.ldap, ['url', 'bindDn', 'startTls', 'tlsVerify'], LDAP_CONTEXT),
    },
    oidc: {
      ...oidc,
      clientSecretEnc: secret<OidcSettings>(newSecret, previous.oidc.clientSecretEnc, oidc, previous.oidc, ['issuer', 'clientId'], OIDC_CONTEXT),
    },
  };
}
