import * as client from 'openid-client';
import { OIDC_CALLBACK_PATH, type OidcSettings } from '@ologicdb/shared';

/** Ce qui doit être relu au retour ; conservé chiffré dans un cookie du navigateur. */
export interface OidcFlow {
  state: string;
  nonce: string;
  verifier: string;
  expiresAt: number;
}

export function discover(settings: OidcSettings, secret: string) {
  const issuer = new URL(settings.issuer);
  return client.discovery(issuer, settings.clientId, undefined, secret ? client.ClientSecretPost(secret) : client.None(), {
    timeout: 10,
    // HTTP n'est acceptable que sur un réseau de confiance ; l'interface le signale.
    ...(issuer.protocol === 'http:' ? { execute: [client.allowInsecureRequests] } : {}),
  });
}

export async function oidcStart(settings: OidcSettings, secret: string): Promise<{ url: string; flow: OidcFlow }> {
  const config = await discover(settings, secret);
  const flow = {
    state: client.randomState(),
    nonce: client.randomNonce(),
    verifier: client.randomPKCECodeVerifier(),
    expiresAt: Date.now() + 10 * 60_000,
  };
  const url = client.buildAuthorizationUrl(config, {
    redirect_uri: settings.publicUrl + OIDC_CALLBACK_PATH,
    scope: settings.scopes,
    state: flow.state,
    nonce: flow.nonce,
    code_challenge: await client.calculatePKCECodeChallenge(flow.verifier),
    code_challenge_method: 'S256',
  });
  return { url: url.href, flow };
}

export interface OidcIdentity {
  subject: string;
  username: string;
  groups: string[];
}

/** `query` : chaîne de la requête de retour, avec son « ? ». */
export async function oidcFinish(settings: OidcSettings, secret: string, flow: OidcFlow, query: string): Promise<OidcIdentity> {
  const config = await discover(settings, secret);
  const tokens = await client.authorizationCodeGrant(config, new URL(settings.publicUrl + OIDC_CALLBACK_PATH + query), {
    pkceCodeVerifier: flow.verifier,
    expectedState: flow.state,
    expectedNonce: flow.nonce,
    idTokenExpected: true,
  });
  let claims: Record<string, unknown> = tokens.claims()!;
  const sub = String(claims.sub);
  const name = (c: Record<string, unknown>) => c.preferred_username ?? c.email ?? c.name;
  if (name(claims) === undefined || claims[settings.groupsClaim] === undefined) {
    if (config.serverMetadata().userinfo_endpoint) {
      claims = { ...(await client.fetchUserInfo(config, tokens.access_token, sub)), ...claims };
    }
  }
  return {
    subject: `${config.serverMetadata().issuer} ${sub}`,
    username: String(name(claims) ?? sub),
    groups: [claims[settings.groupsClaim] ?? []].flat().map(String),
  };
}
