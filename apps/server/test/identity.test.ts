import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { Client } from 'ldapts';
import { MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DIRECTORY_PASSWORD, LDAP, LDAPS_URL, OIDC, seedDirectory } from '../../../test/directory';
import { testLicense, testPublicKey } from '../../../test/license';
import { buildApp } from '../src/app';
import { createContext, type AppContext } from '../src/context';
import { createVault, loadKey } from '../src/crypto';
import { loadEnv } from '../src/env';
import { memberOf, resolveRole } from '../src/identity/provision';
import type { StoreChoice } from '../src/store';

const IT = !!process.env.OLOGICDB_IT;
const PASSWORD = 'mot-de-passe-long';
const MONGO: StoreChoice = { type: 'mongodb', uri: 'mongodb://root:Test_pass_123@127.0.0.1:57017/?authSource=admin', database: 'ologicdb_identity' };

describe('rôles des comptes externes', () => {
  const mapping = { defaultRole: 'reader' as const, adminGroup: '', editorGroup: '', readerGroup: '' };
  it('reconnaît un groupe par son DN ou par son nom', () => {
    const groups = ['cn=DBA,ou=groups,dc=example,dc=org'];
    expect(memberOf(groups, 'dba')).toBe(true);
    expect(memberOf(groups, 'CN=dba,OU=groups,DC=example,DC=org')).toBe(true);
    expect(memberOf(groups, 'groups')).toBe(false);
    expect(memberOf(groups, '')).toBe(false);
  });
  it('prend le rôle le plus élevé, sinon le rôle par défaut', () => {
    const groups = { ...mapping, adminGroup: 'a', editorGroup: 'e' };
    expect(resolveRole(groups, ['e', 'a'])).toEqual({ role: 'admin', managed: true });
    expect(resolveRole(groups, ['autre'])).toEqual({ role: 'reader', managed: true });
    expect(resolveRole({ ...groups, defaultRole: 'none' }, ['autre']).role).toBeNull();
    expect(resolveRole(mapping, [])).toEqual({ role: 'reader', managed: false });
  });
});

const stores: StoreChoice[] = [{ type: 'sqlite' }, MONGO];

describe.runIf(IT).each(stores)('LDAP et SSO, configuration $type', (store) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'ologicdb-identity-'));
  const env = { ...loadEnv({ OLOGICDB_DATA_DIR: dataDir }), webDir: '/absent' };
  let app: FastifyInstance;
  let ctx: AppContext;
  let admin = '';
  // Une adresse par appel : la limite de tentatives ne doit pas fausser la suite.
  let address = 0;

  const call = async (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object, cookie?: string) => {
    const res = await app.inject({
      method, url, payload, remoteAddress: `10.0.0.${++address % 250}`,
      headers: { 'x-ologicdb': '1', ...(cookie ? { cookie } : {}) },
    });
    const session = res.cookies.find((c) => c.name === 'ologicdb_session' && c.value);
    return {
      status: res.statusCode,
      body: res.headers['content-type']?.toString().includes('json') ? res.json() : res.body,
      location: String(res.headers.location ?? ''),
      cookies: res.cookies,
      cookie: session ? `${session.name}=${session.value}` : '',
    };
  };
  const login = (username: string, password = DIRECTORY_PASSWORD) => call('POST', '/api/auth/login', { username, password });
  const users = async () => (await call('GET', '/api/users', undefined, admin)).body as { id: string; username: string; role: string; source: string }[];
  const ldap = { enabled: true, ...LDAP, adminGroup: 'ologicdb-admins', editorGroup: 'ologicdb-editors' };
  const oidc = { enabled: true, ...OIDC, adminGroup: 'ologicdb-admins', editorGroup: 'ologicdb-editors' };
  const save = (settings: object, cookie = admin) => call('PUT', '/api/auth-settings', settings, cookie);

  beforeAll(async () => {
    await seedDirectory();
    if (store.type === 'mongodb') {
      const client = new MongoClient(store.uri);
      await client.db(store.database).dropDatabase();
      await client.close();
    }
    ctx = createContext(env, createVault(loadKey(dataDir)), null, 'jeton', testPublicKey);
    app = await buildApp(ctx);
    const setup = { token: 'jeton', store, admin: { username: 'root', password: PASSWORD }, language: 'fr' };
    admin = (await call('POST', '/api/setup', setup)).cookie;
    await ctx.repo().saveSetting('license', testLicense());
  });
  afterAll(async () => {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('réserve les réglages aux administrateurs et garde les secrets', async () => {
    expect((await call('GET', '/api/auth-settings')).status).toBe(401);
    expect((await call('GET', '/api/auth/providers')).body).toEqual({ ldap: false, oidc: null });
    expect((await save({ ldap: { enabled: true }, oidc: {} })).body.error).toBe('invalid_input');

    const saved = await save({ ldap, oidc });
    expect(saved.body.ldap).toMatchObject({ hasBindPassword: true });
    expect(saved.body.oidc).toMatchObject({ hasClientSecret: true });
    expect(JSON.stringify(saved.body)).not.toContain('secret-du-client');
    expect(JSON.stringify(saved.body)).not.toContain('Test_pass_123');
    expect((await call('GET', '/api/auth/providers')).body).toEqual({ ldap: true, oidc: { label: 'Dex' } });

    // Changer de serveur sans ressaisir le secret l'enverrait ailleurs.
    const { bindPassword: _, ...keptLdap } = ldap;
    const { clientSecret: __, ...keptOidc } = oidc;
    expect((await save({ ldap: keptLdap, oidc: keptOidc })).status).toBe(200);
    expect((await save({ ldap: { ...keptLdap, url: 'ldap://pirate.example' }, oidc: keptOidc })).body.error).toBe('password_required');
    expect((await save({ ldap: keptLdap, oidc: { ...keptOidc, issuer: 'https://pirate.example' } })).body.error).toBe('password_required');
  });

  it('teste l’annuaire et le fournisseur sans enregistrer', async () => {
    const test = (provider: string, settings: object, username = '') =>
      call('POST', '/api/auth-settings/test', { provider, username, settings }, admin);
    const found = await test('ldap', { ldap, oidc }, 'ada');
    expect(found.body.found.groups.join()).toContain('cn=ologicdb-admins');
    expect((await test('ldap', { ldap, oidc }, 'personne')).body).toEqual({ found: null });
    expect((await test('ldap', { ldap: { ...ldap, bindPassword: 'faux' }, oidc })).body.error).toBe('provider_error');
    expect((await test('oidc', { ldap, oidc })).body).toEqual({ issuer: OIDC.issuer });
    // Certificat auto-signé : refusé tant que la vérification est active.
    for (const secure of [{ url: LDAPS_URL }, { startTls: true }]) {
      expect((await test('ldap', { ldap: { ...ldap, ...secure }, oidc })).body.error).toBe('provider_error');
      expect((await test('ldap', { ldap: { ...ldap, ...secure, tlsVerify: false }, oidc }, 'bob')).body.found.dn).toContain('uid=bob');
    }
  });

  it('authentifie par LDAP et déduit le rôle des groupes', async () => {
    const ada = await login('ada');
    expect(ada.body).toMatchObject({ username: 'ada', role: 'admin', source: 'ldap' });
    expect(ada.body).not.toHaveProperty('externalId');
    expect((await login('bob')).body.role).toBe('editor');
    expect((await login('eve')).body.role).toBe('reader');
    expect((await login('ADA')).body.id).toBe(ada.body.id);
    expect((await users()).filter((u) => u.source === 'ldap')).toHaveLength(3);

    for (const [name, password] of [['ada', 'faux'], ['personne', DIRECTORY_PASSWORD], ['*', DIRECTORY_PASSWORD], ['ada)(uid=*', DIRECTORY_PASSWORD]]) {
      expect((await login(name!, password)).body.error).toBe('invalid_credentials');
    }
    // Un nom de compte local ne passe jamais par l'annuaire.
    expect((await login('root')).body.error).toBe('invalid_credentials');
    expect((await login('root', PASSWORD)).status).toBe(200);
    expect((await call('POST', '/api/me/password', { current: DIRECTORY_PASSWORD, next: PASSWORD }, ada.cookie)).body.error).toBe('external_account');
  });

  it('reconnaît une personne déplacée dans l’annuaire', async () => {
    const before = (await login('eve')).body.id;
    const client = new Client({ url: LDAP.url });
    await client.bind(LDAP.bindDn, LDAP.bindPassword);
    const unit = `ou=archives,${LDAP.baseDn}`;
    const old = `uid=eve,${LDAP.baseDn}`;
    const moved = `uid=eve,${unit}`;
    await client.add(unit, { objectClass: 'organizationalUnit' });
    try {
      await client.modifyDN(old, moved);
      expect((await login('eve')).body.id).toBe(before);
    } finally {
      await client.modifyDN(moved, old);
      await client.del(unit);
      await client.unbind();
    }
  });

  it('refuse un compte hors groupe, désactivé, ou quand l’annuaire est arrêté', async () => {
    await save({ ldap: { ...ldap, defaultRole: 'none' }, oidc });
    expect((await login('eve')).body.error).toBe('account_not_allowed');
    expect((await login('bob')).status).toBe(200);

    const bob = await login('bob');
    const id = (await users()).find((u) => u.username === 'bob')!.id;
    await call('PATCH', `/api/users/${id}`, { disabled: true }, admin);
    expect((await call('GET', '/api/connections', undefined, bob.cookie)).status).toBe(401);
    expect((await login('bob')).body.error).toBe('invalid_credentials');

    await save({ ldap: { ...ldap, url: 'ldap://127.0.0.1:1' }, oidc });
    expect((await login('ada')).body.error).toBe('directory_unavailable');
    expect((await login('root', PASSWORD)).status).toBe(200);

    // Désactiver le fournisseur coupe ses sessions.
    await save({ ldap, oidc });
    const ada = await login('ada');
    await save({ ldap: { ...ldap, enabled: false }, oidc });
    expect((await call('GET', '/api/connections', undefined, ada.cookie)).status).toBe(401);
    expect((await login('ada')).body.error).toBe('invalid_credentials');
    await save({ ldap, oidc });
  });

  it('garde toujours un administrateur local', async () => {
    const ada = await login('ada');
    const root = (await users()).find((u) => u.username === 'root')!;
    for (const [method, body] of [['PATCH', { role: 'reader' }], ['PATCH', { disabled: true }], ['DELETE', undefined]] as const) {
      expect((await call(method, `/api/users/${root.id}`, body, ada.cookie)).body.error).toBe('last_local_admin');
    }
  });

  /** Parcourt le formulaire de Dex comme le ferait un navigateur, jusqu'à l'URL de retour. */
  async function authorize(start: string, username: string): Promise<string> {
    let url = start;
    let init: RequestInit = {};
    for (let i = 0; i < 10; i++) {
      const res = await fetch(url, { ...init, redirect: 'manual' });
      init = {};
      const location = res.headers.get('location');
      if (location) {
        url = new URL(location, url).href;
        if (url.startsWith(OIDC.publicUrl)) return url.slice(OIDC.publicUrl.length);
        continue;
      }
      const action = /<form[^>]*action="([^"]+)"/.exec(await res.text())?.[1];
      if (!action) throw new Error(`Dex : ${res.status} ${url}`);
      url = new URL(action.replaceAll('&amp;', '&'), url).href;
      init = { method: 'POST', body: new URLSearchParams({ login: username, password: DIRECTORY_PASSWORD }) };
    }
    throw new Error('Dex : trop de redirections');
  }

  async function sso(username: string, alter: (callback: string) => string = (u) => u, withFlow = true) {
    const start = await call('GET', '/api/auth/oidc/start');
    const flow = start.cookies.find((c) => c.name === 'ologicdb_oidc')!;
    expect(flow).toMatchObject({ httpOnly: true, sameSite: 'Lax' });
    const callback = await authorize(start.location, username);
    return call('GET', alter(callback), undefined, withFlow ? `${flow.name}=${flow.value}` : undefined);
  }

  it('authentifie par SSO', async () => {
    // « ada » existe déjà comme compte LDAP : le SSO ne le reprend pas par son seul nom.
    expect((await sso('ada')).location).toBe('/?sso_error=username_taken');
    await call('DELETE', `/api/users/${(await users()).find((u) => u.username === 'ada')!.id}`, undefined, admin);

    const ada = await sso('ada');
    expect(ada.location).toBe('/');
    expect((await call('GET', '/api/status', undefined, ada.cookie)).body.user).toMatchObject({ username: 'ada', role: 'admin', source: 'oidc' });
    expect((await sso('ada')).cookie).not.toBe('');
    expect((await users()).filter((u) => u.username === 'ada')).toHaveLength(1);
    expect((await sso('root')).location).toBe('/?sso_error=username_taken');
  });

  it('rejette un retour SSO forgé ou rejoué dans un autre navigateur', async () => {
    const failed = '/?sso_error=sso_failed';
    expect((await sso('ada', (u) => u, false)).location).toBe(failed);
    expect((await sso('ada', (u) => u.replace(/state=[^&]+/, 'state=forge'))).location).toBe(failed);
    expect((await sso('ada', (u) => u.replace(/code=[^&]+/, 'code=forge'))).location).toBe(failed);
    expect((await call('GET', '/api/auth/oidc/callback?code=x&state=y', undefined, 'ologicdb_oidc=abc')).location).toBe(failed);
  });

  it('journalise les accès à part des données', async () => {
    const log = (await call('GET', '/api/audit?category=security', undefined, admin)).body as { action: string; username: string; detail: string }[];
    expect(new Set(log.map((e) => e.action))).toEqual(new Set(['login', 'login_failed', 'user', 'settings']));
    expect(log.some((e) => e.action === 'login' && e.username === 'ada')).toBe(true);
    expect(JSON.stringify(log)).not.toContain(DIRECTORY_PASSWORD);
    expect((await call('GET', '/api/audit?category=data', undefined, admin)).body).toEqual([]);
  });
});
