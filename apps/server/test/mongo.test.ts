import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { MongoClient } from 'mongodb';
import { mongoToolsVersion } from '@ologicdb/drivers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testLicense, testPublicKey } from '../../../test/license';
import { buildApp } from '../src/app';
import { createContext, type AppContext } from '../src/context';
import { createVault, loadKey } from '../src/crypto';
import { loadEnv } from '../src/env';
import { maskUri } from '../src/remote';

const IT = !!process.env.OLOGICDB_IT;
const PASSWORD = 'mot-de-passe-long';
const URI = 'mongodb://root:Test_pass_123@127.0.0.1:57017/?authSource=admin&directConnection=true';

const TOOLS = process.env.OLOGICDB_MONGO_TOOLS;
const VERSION = IT ? await mongoToolsVersion(TOOLS) : null;

describe('URI affichée', () => {
  it('masque le mot de passe et les options secrètes', () => {
    expect(maskUri('mongodb+srv://ana:s%40cret@cluster.example.net/db')).toBe('mongodb+srv://ana:***@cluster.example.net/db');
    expect(maskUri('mongodb://ana:a@b/c@h:27017/')).not.toContain('a@b');
    expect(maskUri('mongodb://h1,h2/?tls=true&tlsCertificateKeyFilePassword=abc&proxyPassword=def')).toBe(
      'mongodb://h1,h2/?tls=true&tlsCertificateKeyFilePassword=***&proxyPassword=***',
    );
    expect(maskUri('mongodb://localhost:27017')).toBe('mongodb://localhost:27017');
  });
});

describe.runIf(IT)('API MongoDB', () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'ologicdb-mongo-'));
  const env = { ...loadEnv({ OLOGICDB_DATA_DIR: dataDir, OLOGICDB_MONGO_TOOLS: TOOLS }), webDir: '/absent' };
  const client = new MongoClient(URI);
  let app: FastifyInstance;
  let ctx: AppContext;
  let admin = '';

  const call = async (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object, cookie = admin) => {
    const res = await app.inject({ method, url, payload, headers: { 'x-ologicdb': '1', ...(cookie ? { cookie } : {}) } });
    const session = res.cookies.find((c) => c.name === 'ologicdb_session');
    return { status: res.statusCode, body: res.json(), text: res.body, cookie: session ? `${session.name}=${session.value}` : '' };
  };

  beforeAll(async () => {
    await client.db('ologic_api').dropDatabase();
    await client.db('ologic_api').collection('clients').insertOne({ n: 1 });
    ctx = createContext(env, createVault(loadKey(dataDir)), null, 'jeton', testPublicKey);
    app = await buildApp(ctx);
    const setup = await call('POST', '/api/setup', { token: 'jeton', store: { type: 'sqlite' }, admin: { username: 'root', password: PASSWORD }, language: 'fr' }, '');
    await ctx.repo().saveSetting('license', testLicense());
    admin = setup.cookie;
  });
  afterAll(async () => {
    await client.db('ologic_api').dropDatabase();
    await client.close();
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('enregistre une URI sans jamais la renvoyer en clair', async () => {
    const input = { name: 'Par URI', engine: 'mongodb', useUri: true, uri: URI };
    expect((await call('POST', '/api/connections/test', input)).body.version).toMatch(/^7\./);
    const created = await call('POST', '/api/connections', input);
    expect(created.status).toBe(200);
    expect(created.body.uriMasked).toContain('root:***@');
    const list = await call('GET', '/api/connections');
    for (const text of [created.text, list.text]) {
      expect(text).not.toContain('Test_pass_123');
      expect(text).not.toContain('uriEnc');
    }
    const id = created.body.id;
    // Sans nouvelle URI, celle qui est enregistrée est conservée.
    expect((await call('PUT', `/api/connections/${id}`, { ...input, uri: undefined, name: 'Renommée' })).body.uriMasked).toContain('***');
    const tree = await call('GET', `/api/connections/${id}/mongo/collections?db=ologic_api`);
    expect(tree.body.collections).toEqual([{ name: 'clients', type: 'collection' }]);
  });

  it('exige une URI quand ce mode est choisi', async () => {
    expect((await call('POST', '/api/connections', { name: 'Vide', engine: 'mongodb', useUri: true })).status).toBe(400);
    expect((await call('POST', '/api/connections', { name: 'SQL', engine: 'postgres', useUri: true, uri: URI })).status).toBe(400);
  });

  it('applique les garde-fous selon le rôle, côté serveur', async () => {
    const { id } = (await call('GET', '/api/connections')).body.find((c: { name: string }) => c.name === 'Renommée');
    const user = await call('POST', '/api/users', { username: 'lea', password: PASSWORD, role: 'reader' });
    await call('PUT', `/api/connections/${id}`, { name: 'Renommée', engine: 'mongodb', useUri: true, userIds: [user.body.id] });
    const reader = (await call('POST', '/api/auth/login', { username: 'lea', password: PASSWORD }, '')).cookie;
    const query = { db: 'ologic_api', name: 'clients', filter: '{"$and": [{"$where": "true"}]}' };
    for (const route of ['find', 'count', 'export']) {
      const body = route === 'export' ? { ...query, format: 'json' } : query;
      expect((await call('POST', `/api/connections/${id}/mongo/${route}`, body, reader)).body.error).toBe('forbidden_statement');
    }
    expect((await call('POST', `/api/connections/${id}/mongo/find`, query)).body.documents).toHaveLength(1);
    expect((await call('POST', `/api/connections/${id}/mongo/find`, { ...query, filter: '' }, reader)).body.documents).toHaveLength(1);
    const drop = { db: 'admin', op: { kind: 'dropDatabase', name: 'admin' }, confirm: 'admin' };
    expect((await call('POST', `/api/connections/${id}/admin`, drop)).body.error).toBe('forbidden_statement');
    expect((await call('GET', `/api/connections/${id}/mongo/databases`, undefined, reader)).status).toBe(200);
  });

  it('laisse un lecteur agréger sans jamais écrire', async () => {
    const { id } = (await call('GET', '/api/connections')).body.find((c: { name: string }) => c.name === 'Renommée');
    const reader = (await call('POST', '/api/auth/login', { username: 'lea', password: PASSWORD }, '')).cookie;
    const base = `/api/connections/${id}`;
    const object = { db: 'ologic_api', name: 'clients' };
    const read = '[{"$match": {"n": 1}}]';
    const ok = await call('POST', `${base}/mongo/aggregate`, { ...object, pipeline: read }, reader);
    expect(ok.body.documents).toHaveLength(1);
    const nested = '[{"$lookup": {"from": "clients", "pipeline": [{"$facet": {"x": [{"$merge": {"into": "vol"}}]}}], "as": "y"}}]';
    for (const pipeline of [nested, '[{"$out": "vol"}]']) {
      expect((await call('POST', `${base}/mongo/aggregate`, { ...object, pipeline }, reader)).body.error).toBe('forbidden_statement');
    }
    expect((await client.db('ologic_api').listCollections().toArray()).map((c) => c.name)).toEqual(['clients']);

    const key = (await call('POST', `${base}/mongo/find`, object, reader)).body.keys[0];
    for (const [route, body] of [
      ['mongo/modify', { ...object, keys: [key], unset: 'n' }],
      ['mongo/delete', { ...object, keys: [key] }],
      ['admin', { db: object.db, op: { kind: 'createTable', name: 'vol', columns: [] } }],
    ] as const) {
      expect((await call('POST', `${base}/${route}`, body, reader)).status).toBe(403);
    }

    await call('POST', `${base}/mongo/aggregations`, { ...object, pipeline: read, label: 'Actifs' }, reader);
    const saved = (await call('GET', `${base}/mongo/aggregations?db=ologic_api&name=clients`, undefined, reader)).body;
    expect(saved.find((e: { label?: string }) => e.label === 'Actifs')).toMatchObject({ pipeline: read });
    // Exécutées : la réussie et les deux refusées, propres à l'utilisateur.
    expect(saved.filter((e: { label?: string }) => !e.label)).toHaveLength(3);
    expect((await call('GET', `${base}/mongo/aggregations?db=ologic_api&name=clients`)).body).toEqual([]);
  });

  it('exporte en flux, importe, et supprime par filtre en tâche de fond', async () => {
    const { id } = (await call('GET', '/api/connections')).body.find((c: { name: string }) => c.name === 'Renommée');
    const reader = (await call('POST', '/api/auth/login', { username: 'lea', password: PASSWORD }, '')).cookie;
    const base = `/api/connections/${id}/mongo`;
    const object = { db: 'ologic_api', name: 'flux' };
    const post = async (url: string, body: object, cookie = admin) =>
      app.inject({ method: 'POST', url: `${base}/${url}`, payload: body, headers: { 'x-ologicdb': '1', cookie } });

    const content = '{"a": 1, "t": "=1+1"}\n{"b": {"$numberLong": "9007199254740993"}}\n';
    expect((await call('POST', `${base}/import`, { ...object, content, preview: true })).body).toMatchObject({ format: 'ndjson', count: 2 });
    expect((await call('POST', `${base}/import`, { ...object, content })).body).toMatchObject({ inserted: 2, failed: 0 });
    const csv = (await post('export', { ...object, format: 'csv' }, reader)).body;
    expect(csv.startsWith('\uFEFF_id,a,t,b\r\n')).toBe(true);
    expect(csv).toContain("'=1+1");
    expect(csv).toContain('9007199254740993');
    expect(JSON.parse((await post('export', { ...object, format: 'json' }, reader)).body)).toHaveLength(2);
    expect((await post('export', { ...object, format: 'ndjson' }, reader)).body.trim().split('\n')).toHaveLength(2);
    expect((await post('export', { ...object, format: 'ndjson', filter: '{"$where": "1"}' }, reader)).statusCode).toBe(403);

    for (const route of ['affected', 'jobs', 'import']) {
      expect((await post(route, { ...object, content, expected: 2 }, reader)).statusCode).toBe(403);
    }
    expect((await call('POST', `${base}/jobs`, { ...object, filter: '', expected: 2 })).body.error).toBe('confirmation_required');
    expect((await call('POST', `${base}/jobs`, { ...object, filter: '{"a": 1}', expected: 5 })).body.error).toBe('count_changed');
    const job = (await call('POST', `${base}/jobs`, { ...object, filter: '', expected: 2, confirm: 'flux' })).body;
    await expect.poll(async () => (await call('GET', `${base}/jobs/${job.id}`)).body).toMatchObject({ state: 'done', done: 2 });
    expect(await client.db('ologic_api').collection('flux').countDocuments()).toBe(0);
    await client.db('ologic_api').collection('flux').drop();
  });

  it('n’écrit jamais en aperçu et garde les filtres par collection', async () => {
    const { id } = (await call('GET', '/api/connections')).body.find((c: { name: string }) => c.name === 'Renommée');
    const base = `/api/connections/${id}/mongo`;
    const object = { db: 'ologic_api', name: 'clients' };
    const written = await call('POST', `${base}/aggregate`, { ...object, pipeline: '[{"$match": {}}, {"$out": "vol"}]', preview: true });
    expect(written.body.documents).toHaveLength(1);
    const nested = '[{"$lookup": {"from": "clients", "pipeline": [{"$merge": {"into": "vol"}}], "as": "y"}}]';
    expect((await call('POST', `${base}/aggregate`, { ...object, pipeline: nested, preview: true })).body.error).toBe('forbidden_statement');
    expect((await client.db('ologic_api').listCollections().toArray()).map((c) => c.name)).toEqual(['clients']);

    for (const filter of ['{"n": 1}', '{"n": 1}', '{"n": 2}']) await call('POST', `${base}/filters`, { ...object, filter });
    await call('POST', `${base}/filters`, { ...object, filter: '{"n": 3}', label: 'Trois' });
    const saved = (await call('GET', `${base}/filters?db=ologic_api&name=clients`)).body as { text: string; label?: string }[];
    expect(saved.filter((e) => !e.label).map((e) => JSON.parse(e.text))).toEqual([{ n: 2 }, { n: 1 }]);
    expect(saved.find((e) => e.label === 'Trois')).toBeTruthy();
    expect((await call('GET', `${base}/filters?db=ologic_api&name=autre`)).body).toEqual([]);
  });

  it('réserve le serveur et les comptes MongoDB aux administrateurs', async () => {
    const { id } = (await call('GET', '/api/connections')).body.find((c: { name: string }) => c.name === 'Renommée');
    const base = `/api/connections/${id}/mongo/server`;
    const editor = await call('POST', '/api/users', { username: 'edi', password: PASSWORD, role: 'editor' });
    await call('PUT', `/api/connections/${id}`, { name: 'Renommée', engine: 'mongodb', useUri: true, userIds: [editor.body.id] });
    // Une autre adresse : les connexions précédentes ont épuisé la limite de celle-ci.
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'edi', password: PASSWORD }, headers: { 'x-ologicdb': '1' }, remoteAddress: '10.0.0.9' });
    const cookie = `ologicdb_session=${login.cookies[0]!.value}`;
    for (const route of ['status', 'operations', 'accounts', 'roles?db=admin']) {
      expect((await call('GET', `${base}/${route}`, undefined, cookie)).status).toBe(403);
    }
    expect((await call('POST', `${base}/kill`, { id: '1' }, cookie)).status).toBe(403);
    expect((await call('GET', `${base}/status`)).body).toMatchObject({ topology: 'standalone' });
    expect(Array.isArray((await call('GET', `${base}/operations`)).body)).toBe(true);

    await client.db('ologic_api').command({ dropAllUsersFromDatabase: 1 });
    await client.db('ologic_api').command({ dropAllRolesFromDatabase: 1 });
    const post = (op: object) => call('POST', `${base}/accounts`, op);
    const privileges = '[{"resource": {"db": "ologic_api", "collection": ""}, "actions": ["find"]}]';
    expect((await post({ kind: 'createRole', db: 'ologic_api', role: 'voir', roles: [], privileges })).status).toBe(200);
    expect((await post({ kind: 'createUser', db: 'ologic_api', user: 'zoe', password: PASSWORD, roles: [{ role: 'voir', db: 'ologic_api' }] })).status).toBe(200);
    await post({ kind: 'updateUser', db: 'ologic_api', user: 'zoe', roles: [{ role: 'read', db: 'ologic_api' }] });
    const accounts = (await call('GET', `${base}/accounts`)).body;
    expect(accounts.find((u: { user: string }) => u.user === 'zoe').roles).toEqual([{ role: 'read', db: 'ologic_api' }]);
    const roles = (await call('GET', `${base}/roles?db=ologic_api`)).body;
    expect(roles[0]).toMatchObject({ role: 'voir', builtin: false });
    await post({ kind: 'dropUser', db: 'ologic_api', user: 'zoe' });
    await post({ kind: 'dropRole', db: 'ologic_api', role: 'voir' });
    const audit = JSON.stringify((await call('GET', '/api/audit')).body);
    expect(audit).toContain('createUser');
    expect(audit).not.toContain(PASSWORD);
  });

  it('réserve la gestion de la corbeille à qui peut écrire', async () => {
    const { id } = (await call('GET', '/api/connections')).body.find((c: { name: string }) => c.name === 'Renommée');
    const users = (await call('GET', '/api/users')).body as { id: string; username: string }[];
    await call('PUT', `/api/connections/${id}`, { name: 'Renommée', engine: 'mongodb', useUri: true, userIds: users.filter((u) => u.username !== 'root').map((u) => u.id) });
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'lea', password: PASSWORD }, headers: { 'x-ologicdb': '1' }, remoteAddress: '10.0.0.10' });
    const reader = `ologicdb_session=${login.cookies[0]!.value}`;
    const base = `/api/connections/${id}/mongo/trash`;
    const object = { db: 'ologic_api', name: 'clients' };
    const get = async (cookie = admin) => (await call('GET', `${base}?db=ologic_api&name=clients`, undefined, cookie)).body;

    expect((await call('PUT', base, { ...object, days: 5 }, reader)).status).toBe(403);
    expect((await call('PUT', base, { ...object, days: 5 })).status).toBe(200);
    const found = await call('POST', `/api/connections/${id}/mongo/find`, { ...object, filter: '' });
    expect((await call('POST', `/api/connections/${id}/mongo/delete`, { ...object, keys: found.body.keys })).body.count).toBe(1);

    const { days, total, entries } = await get(reader);
    expect([days, total]).toEqual([5, 1]);
    const keys = [entries[0].key];
    expect((await call('POST', `${base}/restore`, { ...object, keys }, reader)).status).toBe(403);
    expect((await call('POST', `${base}/purge`, { ...object, keys }, reader)).status).toBe(403);
    expect((await call('POST', `${base}/purge`, object)).body.error).toBe('confirmation_required');
    expect((await call('POST', `${base}/restore`, { ...object, keys })).body).toEqual({ restored: 1, skipped: 0 });
    expect((await call('POST', `${base}/purge`, { ...object, confirm: 'clients' })).body).toEqual({ count: 0 });
    expect(JSON.stringify((await call('GET', '/api/audit')).body)).toContain('trash restore');
  });

  it.skipIf(!VERSION)('laisse sauvegarder un lecteur, mais restaurer le seul administrateur', async () => {
    const { id } = (await call('GET', '/api/connections')).body.find((c: { name: string }) => c.name === 'Renommée');
    const base = `/api/connections/${id}/mongo`;
    const login = async (username: string, remoteAddress: string) => {
      const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: PASSWORD }, headers: { 'x-ologicdb': '1' }, remoteAddress });
      return `ologicdb_session=${res.cookies[0]!.value}`;
    };
    const users = (await call('GET', '/api/users')).body as { id: string; username: string }[];
    await call('PUT', `/api/connections/${id}`, { name: 'Renommée', engine: 'mongodb', useUri: true, userIds: users.filter((u) => u.username !== 'root').map((u) => u.id) });
    const reader = await login('lea', '10.0.0.11');
    const editor = await login('edi', '10.0.0.12');

    const backup = await app.inject({ method: 'GET', url: `${base}/backup?db=ologic_api&gzip=1`, headers: { cookie: reader } });
    expect(backup.statusCode).toBe(200);
    expect(backup.headers['content-disposition']).toContain('.archive.gz');
    expect([...backup.rawPayload.subarray(0, 2)]).toEqual([0x1f, 0x8b]);
    expect((await call('GET', `${base}/backup?db=admin`, undefined, reader)).status).toBe(403);

    const restore = (cookie: string, query: string) =>
      app.inject({ method: 'POST', url: `${base}/restore?${query}`, payload: backup.rawPayload, headers: { 'x-ologicdb': '1', 'content-type': 'application/octet-stream', cookie } });
    for (const cookie of [reader, editor]) expect((await restore(cookie, 'db=ologic_api')).statusCode).toBe(403);
    expect((await restore(admin, 'db=ologic_api')).json().error).toBe('restore_conflict');
    expect((await restore(admin, 'db=ologic_api&replace=1')).json().error).toBe('confirmation_required');
    expect((await restore(admin, 'db=admin&replace=1&confirm=admin')).statusCode).toBe(403);
    expect((await restore(admin, 'db=a.b')).statusCode).toBe(400);
    const done = await restore(admin, 'db=ologic_api&replace=1&confirm=ologic_api');
    expect(done.json()).toMatchObject({ failed: 0 });
    const audit = JSON.stringify((await call('GET', '/api/audit')).body);
    expect(audit).toContain('mongorestore --drop');
    expect(audit).not.toContain('Test_pass_123');
    // Aucune archive ne reste sur le serveur.
    expect(readdirSync(dataDir).filter((f) => f.startsWith('restore-'))).toEqual([]);
  });

  it('réserve l’arbre MongoDB à MongoDB', async () => {
    const created = await call('POST', '/api/connections', { name: 'PG', engine: 'postgres', host: '127.0.0.1' });
    expect((await call('GET', `/api/connections/${created.body.id}/mongo/collections?db=x`)).body.error).toBe('unsupported_operation');
  });
});
