import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import pkg from '../../../package.json';
import { testLicense, testPublicKey } from '../../../test/license';
import { buildApp } from '../src/app';
import { createContext, type AppContext } from '../src/context';
import { createVault, loadKey } from '../src/crypto';
import { loadEnv } from '../src/env';
import { createCheckin } from '../src/licensing/checkin';
import { officialPublicKey, readKey } from '../src/licensing/format';
import { RELEASE_DATE } from '../src/licensing/release';
import { licenseState } from '../src/licensing/service';
import server from '../package.json';

const DAY = 86_400_000;
const state = (fields: Record<string, unknown>, now?: number) => licenseState(readKey(testLicense(fields), testPublicKey), RELEASE_DATE, now);

describe('clé de licence', () => {
  it('refuse une autre signature, un autre préfixe et une clé altérée', () => {
    const key = testLicense();
    expect(readKey(key, testPublicKey)?.tier).toBe('pro');
    expect(readKey(key, null)).toBeNull();
    expect(readKey(testLicense({}, 'OLOGIC-V1'), testPublicKey)).toBeNull();
    const [prefix, , signature] = key.split('.');
    const forged = Buffer.from(JSON.stringify({ licenseId: 'x', licensedTo: 'x', tier: 'pro', issuedAt: '2026-01-01' })).toString('base64url');
    expect(readKey(`${prefix}.${forged}.${signature}`, testPublicKey)).toBeNull();
  });

  it('n’accepte pas une clé de test avec la clé publique distribuée', () => {
    expect(officialPublicKey().asymmetricKeyType).toBe('ed25519');
    expect(readKey(testLicense(), officialPublicKey())).toBeNull();
  });

  it('déduit l’état de l’édition, de l’échéance et de la date de la version', () => {
    const expiresAt = '2027-06-01T00:00:00.000Z';
    const expiry = Date.parse(expiresAt);
    expect(state({})).toBe('active');
    expect(state({ tier: 'community' })).toBe('community');
    expect(state({ expiresAt }, expiry - DAY)).toBe('active');
    expect(state({ expiresAt }, expiry + 13 * DAY)).toBe('grace');
    expect(state({ expiresAt }, expiry + 15 * DAY)).toBe('expired');
    expect(state({ supportUntil: RELEASE_DATE })).toBe('active');
    expect(state({ supportUntil: '2020-01-01' })).toBe('outdated');
  });

  it('suit la version du dépôt', () => {
    expect(server.version).toBe(pkg.version);
    expect(Date.parse(RELEASE_DATE)).not.toBeNaN();
  });
});

describe('éditions et envoi à OlogicLicensing', () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'ologicdb-license-'));
  const env = { ...loadEnv({ OLOGICDB_DATA_DIR: dataDir }), webDir: '/absent' };
  let ctx: AppContext;
  let app: FastifyInstance;
  let service: Server;
  let url = '';
  let admin = '';
  let received: Record<string, unknown>[] = [];
  let reply: { status: number; body?: unknown } = { status: 204 };
  let address = 0;

  const call = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', route: string, payload?: object) => {
    const res = await app.inject({
      method, url: route, payload, remoteAddress: `10.2.0.${++address % 250}`, headers: { 'x-ologicdb': '1', ...(admin ? { cookie: admin } : {}) },
    });
    const session = res.cookies.find((c) => c.name === 'ologicdb_session');
    return { status: res.statusCode, body: res.json(), cookie: session ? `${session.name}=${session.value}` : '' };
  };
  const activate = (fields: Record<string, unknown> = {}) => call('PUT', '/api/license', { key: testLicense(fields) });

  beforeAll(async () => {
    service = createServer((req, res) => {
      let data = '';
      req.on('data', (chunk) => (data += chunk));
      req.on('end', () => {
        received.push(JSON.parse(data));
        res.writeHead(reply.status, { 'content-type': 'application/json' });
        res.end(reply.body ? JSON.stringify(reply.body) : undefined);
      });
    });
    await new Promise<void>((resolve) => service.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(service.address() as AddressInfo).port}/`;
    ctx = createContext(env, createVault(loadKey(dataDir)), null, 'jeton', testPublicKey);
    ctx.checkin = createCheckin(ctx, { url, retryDelaysMs: [] });
    app = await buildApp(ctx);
    const setup = { token: 'jeton', store: { type: 'sqlite' }, admin: { username: 'root', password: 'mot-de-passe-long' }, language: 'fr' };
    // L'installation déclenche un premier envoi : il est attendu avant la suite.
    admin = (await call('POST', '/api/setup', setup)).cookie;
    await vi.waitFor(async () => expect(await ctx.repo().getSetting('checkin')).toBeTruthy());
  });
  afterAll(async () => {
    ctx.checkin?.stop();
    await app.close();
    service.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('réserve les fonctions Pro', async () => {
    expect((await call('GET', '/api/status')).body.license).toEqual({ edition: 'community', features: [] });
    const refused: [method: 'GET' | 'POST' | 'PUT', route: string, payload?: object][] = [
      ['GET', '/api/compare?source=a&sourceDb=b&target=c&targetDb=d'],
      ['GET', '/api/connections/x/diagram?db=main'],
      ['POST', '/api/connections/x/assistant', { db: 'main', question: 'Liste' }],
      ['POST', '/api/ai-settings/test', {}],
      ['POST', '/api/auth-settings/test', { provider: 'ldap', settings: {} }],
    ];
    for (const [method, route, payload] of refused) {
      expect([route, (await call(method, route, payload)).body]).toEqual([route, { error: 'license_required' }]);
    }
    const ldap = { enabled: true, url: 'ldap://127.0.0.1', bindDn: 'cn=a', bindPassword: 'b', baseDn: 'dc=c' };
    const current = (await call('GET', '/api/auth-settings')).body;
    const saved = await call('PUT', '/api/auth-settings', { ...current, ldap: { ...current.ldap, ...ldap } });
    expect(saved.body.error).toBe('license_required');
  });

  it('limite le journal affiché à 7 jours', async () => {
    const entry = { username: 'root', action: 'settings' as const, connection: '', detail: '' };
    await ctx.repo().addAudit({ ...entry, at: Date.now() - 8 * DAY, target: 'ancien' });
    const targets = async () => ((await call('GET', '/api/audit')).body as { target: string }[]).map((e) => e.target);
    expect(await targets()).not.toContain('ancien');
    await activate();
    expect(await targets()).toContain('ancien');
    await call('DELETE', '/api/license');
  });

  it('refuse une clé sans droit et accepte une clé valable', async () => {
    expect((await call('PUT', '/api/license', { key: 'n’importe quoi' })).body.error).toBe('license_invalid');
    expect((await activate({ expiresAt: '2020-01-01' })).body.error).toBe('license_expired');
    expect((await activate({ supportUntil: '2020-01-01' })).body.error).toBe('license_outdated');
    expect((await activate()).body).toMatchObject({ edition: 'pro', state: 'active', licensedTo: 'Essais' });
    expect((await call('DELETE', '/api/license')).body.edition).toBe('community');
  });

  it('s’annonce sans donnée nominative', async () => {
    received = [];
    await call('POST', '/api/license/checkin');
    expect(received[0]).toMatchObject({
      schema: 1, product: 'ologicdb', version: pkg.version, installType: 'standalone', license: null, usage: { users: 1, connections: 0, engines: [] },
    });
    expect(received[0]!.instanceId).toBe((await call('GET', '/api/license')).body.instanceId);
    expect(JSON.stringify(received[0])).not.toContain('root');
  });

  it('applique la clé reçue en ligne, sans revenir à une plus ancienne', async () => {
    reply = { status: 200, body: { license: testLicense({ licensedTo: 'En ligne', issuedAt: '2026-06-01' }) } };
    expect((await call('POST', '/api/license/checkin')).body).toMatchObject({ edition: 'pro', licensedTo: 'En ligne' });
    for (const license of [testLicense({ issuedAt: '2026-02-01' }), 'fausse', testLicense({ issuedAt: '2026-07-01', expiresAt: '2020-01-01' })]) {
      reply = { status: 200, body: { license } };
      expect((await call('POST', '/api/license/checkin')).body.licensedTo).toBe('En ligne');
    }
  });

  it('garde l’édition Pro quand le service est injoignable', async () => {
    reply = { status: 500 };
    const view = (await call('POST', '/api/license/checkin')).body;
    expect(view).toMatchObject({ edition: 'pro', checkin: { last: { result: 'HTTP_500' } } });
  });
});
