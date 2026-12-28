import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { createContext } from '../src/context';
import { createVault, loadKey } from '../src/crypto';
import { loadEnv } from '../src/env';
import { maskUri } from '../src/remote';

const IT = !!process.env.OLOGICDB_IT;
const PASSWORD = 'mot-de-passe-long';
const URI = 'mongodb://root:Test_pass_123@127.0.0.1:57017/?authSource=admin&directConnection=true';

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
  const env = { ...loadEnv({ OLOGICDB_DATA_DIR: dataDir }), webDir: '/absent' };
  const client = new MongoClient(URI);
  let app: FastifyInstance;
  let admin = '';

  const call = async (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object, cookie = admin) => {
    const res = await app.inject({ method, url, payload, headers: { 'x-ologicdb': '1', ...(cookie ? { cookie } : {}) } });
    const session = res.cookies.find((c) => c.name === 'ologicdb_session');
    return { status: res.statusCode, body: res.json(), text: res.body, cookie: session ? `${session.name}=${session.value}` : '' };
  };

  beforeAll(async () => {
    await client.db('ologic_api').dropDatabase();
    await client.db('ologic_api').collection('clients').insertOne({ n: 1 });
    app = await buildApp(createContext(env, createVault(loadKey(dataDir)), null, 'jeton'));
    const setup = await call('POST', '/api/setup', { token: 'jeton', store: { type: 'sqlite' }, admin: { username: 'root', password: PASSWORD }, language: 'fr' }, '');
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

  it('réserve l’arbre MongoDB à MongoDB', async () => {
    const created = await call('POST', '/api/connections', { name: 'PG', engine: 'postgres', host: '127.0.0.1' });
    expect((await call('GET', `/api/connections/${created.body.id}/mongo/collections?db=x`)).body.error).toBe('unsupported_operation');
  });
});
