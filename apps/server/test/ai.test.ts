import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildPrompt, SCHEMA_MAX } from '../src/ai/prompt';
import { testLicense, testPublicKey } from '../../../test/license';
import { buildApp } from '../src/app';
import { createContext, type AppContext } from '../src/context';
import { createVault, loadKey } from '../src/crypto';
import { loadEnv } from '../src/env';

const PASSWORD = 'mot-de-passe-long';
const KEY = 'cle-de-test-secrete';

describe('demande envoyée au modèle', () => {
  it('contient des noms, des types et la question', () => {
    const tables = [{ schema: 'app', name: 'client', columns: ['id', 'nom'], types: ['integer', ''] }];
    const prompt = buildPrompt('postgres', 'shop', tables, 'Combien de clients ?', 'fr');
    expect(prompt.message).toContain('- app.client (id integer, nom)');
    expect(prompt.message).toContain('Question: Combien de clients ?');
    expect(prompt.system).toContain('PostgreSQL');
    expect(prompt.system).toContain('in French');
    expect(prompt.partial).toBe(false);
  });

  it('signale un schéma trop grand au lieu de le couper en silence', () => {
    const tables = Array.from({ length: 3000 }, (_, i) => ({ name: `table_${i}_${'x'.repeat(60)}`, columns: [] }));
    const prompt = buildPrompt('mongodb', 'shop', tables, 'q', 'en');
    expect(prompt.partial).toBe(true);
    expect(prompt.message.length).toBeLessThan(SCHEMA_MAX + 500);
    expect(prompt.message).toContain('(The list is incomplete.)');
  });
});

describe('assistant IA', () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'ologicdb-ai-'));
  const env = { ...loadEnv({ OLOGICDB_DATA_DIR: dataDir }), webDir: '/absent' };
  let app: FastifyInstance;
  let ctx: AppContext;
  let provider: Server;
  let url = '';
  let admin = '';
  let reader = '';
  let connectionId = '';
  // Faux fournisseur : retient ce qu'il reçoit et répond ce que le test décide.
  let received: { path: string; headers: IncomingHttpHeaders; body: Record<string, unknown> }[] = [];
  let answer: { status: number; body: unknown; headers?: Record<string, string> };

  const anthropic = (text: string, stop_reason = 'end_turn') => ({
    status: 200,
    body: {
      id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-6', stop_reason,
      content: [{ type: 'text', text }], usage: { input_tokens: 1, output_tokens: 1 },
    },
  });
  const openai = (content: string) => ({ status: 200, body: { choices: [{ finish_reason: 'stop', message: { content } }] } });
  const SUGGESTION = JSON.stringify({ query: 'delete from client', explanation: 'Supprime tout.' });

  // Une adresse par appel : la limite de demandes ne doit pas fausser la suite.
  let address = 0;
  const call = async (method: 'GET' | 'POST' | 'PUT', route: string, payload?: object, cookie = admin) => {
    const res = await app.inject({
      method, url: route, payload, remoteAddress: `10.1.0.${++address % 250}`,
      headers: { 'x-ologicdb': '1', ...(cookie ? { cookie } : {}) },
    });
    const session = res.cookies.find((c) => c.name === 'ologicdb_session');
    return { status: res.statusCode, body: res.json(), cookie: session ? `${session.name}=${session.value}` : '' };
  };
  const connection = { name: 'Boutique', engine: 'sqlite', file: 'shop.db' };
  const ask = (route = '', cookie = admin) =>
    call('POST', `/api/connections/${connectionId}/assistant${route}`, { db: 'main', question: 'Vide les clients' }, cookie);
  const settings = () => ({ enabled: true, provider: 'anthropic', baseUrl: url, model: 'claude-opus-5-6' });

  beforeAll(async () => {
    provider = createServer((req, res) => {
      let data = '';
      req.on('data', (chunk) => (data += chunk));
      req.on('end', () => {
        received.push({ path: req.url!, headers: req.headers, body: JSON.parse(data) });
        res.writeHead(answer.status, { 'content-type': 'application/json', ...answer.headers });
        res.end(JSON.stringify(answer.body));
      });
    });
    await new Promise<void>((resolve) => provider.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;

    const sqliteDir = env.sqliteDirs[0]!;
    mkdirSync(sqliteDir, { recursive: true });
    const db = new Database(path.join(sqliteDir, 'shop.db'));
    db.exec("create table client (id integer primary key, email text); insert into client values (1, 'donnee-privee@example.org')");
    db.close();
    ctx = createContext(env, createVault(loadKey(dataDir)), null, 'jeton', testPublicKey);
    app = await buildApp(ctx);
    const setup = { token: 'jeton', store: { type: 'sqlite' }, admin: { username: 'root', password: PASSWORD }, language: 'fr' };
    admin = (await call('POST', '/api/setup', setup, '')).cookie;
    await ctx.repo().saveSetting('license', testLicense());
    const lea = await call('POST', '/api/users', { username: 'lea', password: PASSWORD, role: 'reader' });
    reader = (await call('POST', '/api/auth/login', { username: 'lea', password: PASSWORD }, '')).cookie;
    connectionId = (await call('POST', '/api/connections', { ...connection, userIds: [lea.body.id] })).body.id;
  });
  afterAll(async () => {
    await app.close();
    provider.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  beforeEach(() => {
    received = [];
    answer = anthropic(SUGGESTION);
  });

  const offered = async (cookie = reader) => (await call('GET', '/api/connections', undefined, cookie)).body[0].assistant;

  it('est désactivé par défaut, globalement puis par connexion', async () => {
    expect((await call('GET', '/api/ai-settings')).body).toMatchObject({ enabled: false, model: 'claude-opus-5-6', hasApiKey: false });
    expect(await offered()).toBe(false);
    expect((await ask()).body.error).toBe('ai_disabled');

    expect((await call('PUT', '/api/ai-settings', settings())).body.error).toBe('api_key_required');
    const saved = await call('PUT', '/api/ai-settings', { ...settings(), apiKey: KEY });
    expect(saved.body).toMatchObject({ enabled: true, hasApiKey: true });
    expect(JSON.stringify(saved.body)).not.toContain(KEY);
    // La connexion n'a pas encore donné son accord.
    expect(await offered()).toBe(false);
    expect((await ask('/preview')).body.error).toBe('ai_disabled');

    await call('PUT', `/api/connections/${connectionId}`, { ...connection, userIds: [(await call('GET', '/api/users')).body.find((u: { username: string }) => u.username === 'lea').id], ai: true });
    expect(await offered()).toBe(true);
    expect(received).toEqual([]);
  });

  it('réserve les réglages aux administrateurs', async () => {
    expect((await call('GET', '/api/ai-settings', undefined, reader)).status).toBe(403);
    expect((await call('PUT', '/api/ai-settings', settings(), reader)).status).toBe(403);
    expect((await call('POST', '/api/ai-settings/test', settings(), reader)).status).toBe(403);
  });

  it('n’envoie la clé qu’à l’adresse pour laquelle elle a été saisie', async () => {
    const moved = { ...settings(), baseUrl: 'http://pirate.example' };
    expect((await call('PUT', '/api/ai-settings', moved)).body.error).toBe('api_key_required');
    expect((await call('POST', '/api/ai-settings/test', moved)).body.error).toBe('api_key_required');
    expect((await call('PUT', '/api/ai-settings', settings())).body.hasApiKey).toBe(true);
  });

  it('montre ce qui serait envoyé, sans rien envoyer ni aucune donnée', async () => {
    const { body } = await ask('/preview', reader);
    expect(body.message).toContain('- client (id INTEGER, email TEXT)');
    expect(JSON.stringify(body)).not.toContain('donnee-privee');
    expect(received).toEqual([]);
  });

  it('interroge Claude, propose la requête sans l’exécuter et la journalise', async () => {
    // Des identifiants présents dans l'environnement du serveur ne doivent pas servir.
    process.env.ANTHROPIC_AUTH_TOKEN = 'jeton-de-l-environnement';
    const { body } = await ask();
    delete process.env.ANTHROPIC_AUTH_TOKEN;
    expect(body).toEqual({ query: 'delete from client', explanation: 'Supprime tout.', partial: false });

    const [sent] = received;
    expect(sent!.path).toMatch(/^\/v1\/messages/);
    // La clé saisie, et rien qui vienne de l'environnement.
    expect(sent!.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(sent!.headers['anthropic-beta']).toContain('server-side-fallback-2026-07-01');
    expect(sent!.body).toMatchObject({
      model: 'claude-opus-5-6', max_tokens: 16000, fallbacks: 'default',
      output_config: { effort: 'medium', format: { type: 'json_schema' } },
    });
    expect(sent!.body).not.toHaveProperty('thinking');
    expect(JSON.stringify(sent!.body)).not.toContain('donnee-privee');

    const rows = await call('POST', `/api/connections/${connectionId}/query`, { db: 'main', text: 'select count(*) from client' });
    expect(rows.body.sets[0].rows).toEqual([[1]]);
    const log = (await call('GET', '/api/audit?category=data')).body as { action: string; detail: string }[];
    expect(log.find((e) => e.action === 'ai')?.detail).toBe('Vide les clients');
  });

  it('n’envoie ni relais ni effort à un modèle qui les refuse', async () => {
    await call('PUT', '/api/ai-settings', { ...settings(), model: 'claude-haiku-4-5' });
    await ask();
    expect(received[0]!.body).not.toHaveProperty('fallbacks');
    expect(received[0]!.body.output_config).not.toHaveProperty('effort');
    await call('PUT', '/api/ai-settings', settings());
  });

  it('distingue un refus d’une panne, sans détail pour l’utilisateur', async () => {
    answer = anthropic('', 'refusal');
    expect((await ask('', reader)).body).toEqual({ error: 'ai_refused' });
    answer = anthropic('{"query": "sel', 'max_tokens');
    expect((await ask('', reader)).body).toEqual({ error: 'ai_failed' });
    answer = { status: 401, body: { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } } };
    expect((await ask('', reader)).body).toEqual({ error: 'ai_failed' });
    // L'administrateur, lui, voit la cause en testant.
    expect((await call('POST', '/api/ai-settings/test', settings())).body.detail).toContain('invalid x-api-key');
  });

  it('fonctionne avec un serveur compatible OpenAI, sans clé', async () => {
    const local = { enabled: true, provider: 'openai', baseUrl: `${url}/v1`, model: 'local', apiKey: '' };
    expect((await call('PUT', '/api/ai-settings', { ...local, baseUrl: '' })).status).toBe(400);
    expect((await call('PUT', '/api/ai-settings', local)).body.hasApiKey).toBe(false);
    answer = openai('<think>{non}</think>Voici :\n```json\n{"query": {"collection": "c"}, "explanation": "ok"}\n```');
    const { body } = await ask();
    expect(JSON.parse(body.query)).toEqual({ collection: 'c' });
    expect(received[0]!.path).toBe('/v1/chat/completions');
    expect(received[0]!.headers.authorization).toBeUndefined();
    expect(JSON.stringify(received[0]!.body)).not.toContain('donnee-privee');

    answer = openai('Je ne sais pas.');
    expect((await ask()).body.error).toBe('ai_failed');
    answer = { status: 307, body: {}, headers: { location: `${url}/ailleurs` } };
    received = [];
    expect((await ask()).body.error).toBe('ai_failed');
    expect(received).toHaveLength(1);
  });

  it('se coupe aussitôt', async () => {
    await call('PUT', '/api/ai-settings', { enabled: false, provider: 'openai', baseUrl: `${url}/v1`, model: 'local' });
    expect((await ask()).body.error).toBe('ai_disabled');
    expect(await offered()).toBe(false);
    expect(received).toEqual([]);
  });
});
