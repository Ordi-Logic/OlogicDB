import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testLicense, testPublicKey } from '../../../test/license';
import { buildApp } from '../src/app';
import { createContext, type AppContext } from '../src/context';
import { createVault, loadKey } from '../src/crypto';
import { loadEnv } from '../src/env';
import { openStore, readBootstrap, type StoreChoice } from '../src/store';

const IT = !!process.env.OLOGICDB_IT;
const MONGO: StoreChoice = { type: 'mongodb', uri: 'mongodb://root:Test_pass_123@127.0.0.1:57017/?authSource=admin', database: 'ologicdb_test' };
const PASSWORD = 'mot-de-passe-long';

const stores: StoreChoice[] = [{ type: 'sqlite' }, MONGO];

describe.each(stores)('API avec configuration $type', (store) => {
  const enabled = store.type === 'sqlite' || IT;
  const dataDir = mkdtempSync(path.join(tmpdir(), 'ologicdb-api-'));
  const env = { ...loadEnv({ OLOGICDB_DATA_DIR: dataDir }), webDir: '/absent' };
  const vault = createVault(loadKey(dataDir));
  let app: FastifyInstance;
  let ctx: AppContext;

  beforeAll(async () => {
    if (store.type === 'mongodb' && IT) {
      const client = new MongoClient(store.uri);
      await client.db(store.database).dropDatabase();
      await client.close();
    }
    const sqliteDir = env.sqliteDirs[0]!;
    mkdirSync(sqliteDir, { recursive: true });
    const db = new Database(path.join(sqliteDir, 'shop.db'));
    db.exec('create table product (id integer primary key, label text)');
    db.close();
    const sales = new Database(path.join(sqliteDir, 'ventes.db'));
    sales.exec(`create table client (id integer primary key, nom text);
      create table vente (client_id integer, montant decimal(10,2), jour date);
      insert into client values (1, 'Ana'), (2, 'Bo');
      insert into vente values (1, 0.10, '2026-01-05'), (1, 0.20, '2026-02-05'), (2, 5, '2026-04-05')`);
    sales.close();
    const regions = new Database(path.join(sqliteDir, 'regions.db'));
    regions.exec("create table region (client integer, region text); insert into region values (1, 'Est')");
    regions.close();
    ctx = createContext(env, vault, null, 'jeton', testPublicKey);
    app = await buildApp(ctx);
  });
  afterAll(async () => {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const call = async (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object, cookie?: string) => {
    const res = await app.inject({ method, url, payload, headers: { 'x-ologicdb': '1', ...(cookie ? { cookie } : {}) } });
    const session = res.cookies.find((c) => c.name === 'ologicdb_session');
    return { status: res.statusCode, body: res.json(), cookie: session ? `${session.name}=${session.value}` : '' };
  };
  const login = (username: string, password = PASSWORD) => call('POST', '/api/auth/login', { username, password });

  let admin = '';
  let reader = '';
  let readerId = '';
  let connectionId = '';

  describe.runIf(enabled)('parcours', () => {
    it('exige le jeton d’installation', async () => {
      expect((await call('GET', '/api/status')).body).toEqual({ installed: false, user: null });
      expect((await login('root')).body.error).toBe('not_installed');
      const setup = { token: 'faux', store, admin: { username: 'root', password: PASSWORD }, language: 'fr' };
      expect((await call('POST', '/api/setup', setup)).body.error).toBe('invalid_setup_token');
      const ok = await call('POST', '/api/setup', { ...setup, token: 'jeton' });
      expect(ok.status).toBe(200);
      expect(ok.body).not.toHaveProperty('passwordHash');
      admin = ok.cookie;
      await ctx.repo().saveSetting('license', testLicense());
      expect((await call('POST', '/api/setup', setup)).status).toBe(409);
      expect(readBootstrap(dataDir, vault)).toEqual(store);
    });

    it('refuse les écritures sans en-tête anti-CSRF', async () => {
      const res = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie: admin } });
      expect(res.statusCode).toBe(403);
    });

    it('refuse un anonyme avant de lire le corps', async () => {
      // Un corps illisible : refusé à la lecture, il donnerait 400.
      for (const url of ['/api/connections/x/import', '/api/connections/x/mongo/import', '/api/connections/x/rows']) {
        const res = await app.inject({ method: 'POST', url, payload: '{', headers: { 'x-ologicdb': '1', 'content-type': 'application/json' } });
        expect([res.statusCode, res.json().error], url).toEqual([401, 'unauthenticated']);
      }
    });

    it('protège aussi une URL encodée', async () => {
      const res = await app.inject({ method: 'POST', url: '/%61pi/auth/logout', headers: { cookie: admin } });
      expect(res.statusCode).toBe(403);
      const status = await app.inject({ method: 'GET', url: '/%61pi/status' });
      expect(status.headers['cache-control']).toBe('no-store');
    });

    it('ne croit que le proxy voisin', async () => {
      const proxied = await buildApp({ ...ctx, env: { ...env, trustProxy: 1 } } as AppContext);
      let seen = '';
      proxied.addHook('onResponse', async (req) => void (seen = req.ip));
      await proxied.inject({ method: 'GET', url: '/api/auth/providers', headers: { 'x-forwarded-for': '6.6.6.6, 10.0.0.2' } });
      // `proxied` partage le stockage de l'application : le fermer couperait les tests suivants.
      expect(seen).toBe('10.0.0.2');
    });

    it('limite les essais sur un compte, quelle que soit l’adresse', async () => {
      const attempt = (n: number) =>
        app.inject({
          method: 'POST', url: '/api/auth/login', remoteAddress: `10.1.0.${n}`, headers: { 'x-ologicdb': '1' },
          payload: { username: n % 2 ? 'Cible' : 'cible', password: 'faux' },
        });
      for (let i = 1; i <= 30; i++) expect((await attempt(i)).statusCode).toBe(401);
      expect((await attempt(31)).statusCode).toBe(429);
    });

    it('authentifie', async () => {
      expect((await login('root', 'mauvais')).status).toBe(401);
      expect((await login('inconnu')).status).toBe(401);
      expect((await login('ROOT')).status).toBe(200);
      expect((await call('GET', '/api/users')).status).toBe(401);
    });

    it('gère les utilisateurs et protège le compte courant', async () => {
      const created = await call('POST', '/api/users', { username: 'lea', password: PASSWORD, role: 'reader' }, admin);
      expect(created.status).toBe(200);
      readerId = created.body.id;
      expect((await call('POST', '/api/users', { username: 'LEA', password: PASSWORD, role: 'reader' }, admin)).body.error).toBe('username_taken');
      reader = (await login('lea')).cookie;
      expect((await call('GET', '/api/users', undefined, reader)).status).toBe(403);
      const me = (await call('GET', '/api/status', undefined, admin)).body.user;
      expect((await call('PATCH', `/api/users/${me.id}`, { role: 'reader' }, admin)).body.error).toBe('cannot_modify_self');
      expect((await call('DELETE', `/api/users/${me.id}`, undefined, admin)).body.error).toBe('cannot_modify_self');
    });

    it('enregistre une connexion sans exposer le mot de passe', async () => {
      const input = { name: 'PG', engine: 'postgres', host: 'db.local', port: 5432, username: 'u', password: 'secret-db' };
      const created = await call('POST', '/api/connections', input, admin);
      expect(created.body).toMatchObject({ hasPassword: true });
      expect(JSON.stringify((await call('GET', '/api/connections', undefined, admin)).body)).not.toContain('secret-db');

      const { password: _, ...without } = input;
      const id = created.body.id;
      expect((await call('PUT', `/api/connections/${id}`, { ...without, name: 'PG 2' }, admin)).body.hasPassword).toBe(true);
      expect((await call('PUT', `/api/connections/${id}`, { ...without, host: 'pirate.example' }, admin)).body.error).toBe('password_required');
      expect((await call('POST', '/api/connections/test', { ...without, id, host: 'pirate.example' }, admin)).body.error).toBe('password_required');
      await call('DELETE', `/api/connections/${id}`, undefined, admin);
    });

    it('limite SQLite au dossier autorisé', async () => {
      const test = (file: string) => call('POST', '/api/connections/test', { name: 'x', engine: 'sqlite', file }, admin);
      symlinkSync('/etc/hostname', path.join(env.sqliteDirs[0]!, 'lien.db'));
      for (const file of ['/etc/passwd', '../config.sqlite', path.join(dataDir, 'config.sqlite'), 'lien.db']) {
        expect((await test(file)).body.error, file).toBe('sqlite_path_forbidden');
      }
      expect((await test('absent.db')).body.error).toBe('sqlite_not_found');
      expect((await test('shop.db')).body.version).toMatch(/^3\./);
    });

    it('n’ouvre une connexion qu’aux utilisateurs autorisés', async () => {
      const input = { name: 'Boutique', engine: 'sqlite', file: 'shop.db' };
      connectionId = (await call('POST', '/api/connections', input, admin)).body.id;
      const base = `/api/connections/${connectionId}`;
      expect((await call('GET', '/api/connections', undefined, reader)).body).toEqual([]);
      expect((await call('GET', `${base}/databases`, undefined, reader)).status).toBe(404);

      await call('PUT', base, { ...input, userIds: [readerId] }, admin);
      expect((await call('GET', '/api/connections', undefined, reader)).body).toEqual([{ id: connectionId, name: 'Boutique', engine: 'sqlite', canQuery: true, assistant: false }]);
      expect((await call('GET', `${base}/objects?db=main`, undefined, reader)).body).toEqual([{ name: 'product', kind: 'table' }]);
      const described = await call('GET', `${base}/describe?db=main&name=product`, undefined, reader);
      expect(described.body.columns.map((c: { name: string }) => c.name)).toEqual(['id', 'label']);
      expect((await call('PUT', base, input, reader)).status).toBe(403);
    });

    it('réserve les écritures aux éditeurs et les journalise', async () => {
      const base = `/api/connections/${connectionId}`;
      const object = { db: 'main', name: 'product' };
      const browse = async (cookie: string) => (await call('POST', `${base}/browse`, object, cookie)).body;

      expect((await call('POST', `${base}/rows`, { ...object, values: { label: 'x' } }, reader)).status).toBe(403);
      expect((await call('PATCH', `${base}/rows`, { ...object, key: { id: 1 }, values: { label: 'y' } }, reader)).status).toBe(403);
      expect((await call('DELETE', `${base}/rows`, { ...object, key: { id: 1 } }, reader)).status).toBe(403);
      expect((await call('GET', '/api/audit', undefined, reader)).status).toBe(403);

      expect((await call('POST', `${base}/rows`, { ...object, values: { id: 1, label: '=HYPERLINK("x")' } }, admin)).status).toBe(200);
      expect((await browse(reader)).rows).toEqual([[1, '=HYPERLINK("x")']]);
      expect((await call('POST', `${base}/count`, object, reader)).body).toEqual({ count: 1 });

      await call('PATCH', `/api/users/${readerId}`, { role: 'editor' }, admin);
      expect((await call('PATCH', `${base}/rows`, { ...object, key: { id: 1 }, values: { label: 'secret-value' } }, reader)).status).toBe(200);
      expect((await call('DELETE', `${base}/rows`, { ...object, key: { id: 99 } }, reader)).body.error).toBe('row_not_found');
      expect((await call('DELETE', `${base}/rows`, { ...object, key: {} }, reader)).body.error).toBe('not_editable');

      const log = (await call('GET', '/api/audit?category=data', undefined, admin)).body;
      expect(log.map((e: { action: string }) => e.action)).toEqual(['update', 'insert']);
      expect(log[0]).toMatchObject({ username: 'lea', connection: 'Boutique', target: 'main.product', detail: '{"id":1} : label' });
      expect(JSON.stringify(log)).not.toContain('secret-value');
    });

    it('exporte en CSV sans formule exécutable, et en JSON', async () => {
      const base = `/api/connections/${connectionId}`;
      await call('PATCH', `${base}/rows`, { db: 'main', name: 'product', key: { id: 1 }, values: { label: '=1+1, "a"' } }, admin);
      const download = (format: string) =>
        app.inject({ method: 'POST', url: `${base}/export`, payload: { db: 'main', name: 'product', format }, headers: { 'x-ologicdb': '1', cookie: reader } });
      const csv = await download('csv');
      expect(csv.headers['content-disposition']).toBe('attachment');
      expect(csv.body).toBe('\uFEFFid,label\r\n1,"\'=1+1, ""a"""\r\n');
      expect((await download('json')).json()).toEqual([{ id: 1, label: '=1+1, "a"' }]);
    });

    it('n’ouvre pas les données d’une connexion non attribuée', async () => {
      const other = (await call('POST', '/api/connections', { name: 'Autre', engine: 'sqlite', file: 'shop.db' }, admin)).body.id;
      const res = await call('POST', `/api/connections/${other}/browse`, { db: 'main', name: 'product' }, reader);
      expect(res.status).toBe(404);
      await call('DELETE', `/api/connections/${other}`, undefined, admin);
    });

    it('désactive une connexion sans la perdre', async () => {
      const base = `/api/connections/${connectionId}`;
      const browse = (cookie: string) => call('POST', `${base}/browse`, { db: 'main', name: 'product' }, cookie);
      expect((await call('PATCH', base, { disabled: true }, reader)).status).toBe(403);
      expect((await call('PATCH', base, { disabled: true }, admin)).body).toMatchObject({ disabled: true, userIds: [readerId] });

      expect((await call('GET', '/api/connections', undefined, reader)).body).toEqual([]);
      for (const cookie of [reader, admin]) expect((await browse(cookie)).body.error).toBe('connection_disabled');
      expect((await call('GET', `${base}/databases`, undefined, admin)).status).toBe(409);
      // La modifier ne la réactive pas.
      const input = { name: 'Boutique', engine: 'sqlite', file: 'shop.db', userIds: [readerId] };
      expect((await call('PUT', base, input, admin)).body.disabled).toBe(true);

      expect((await call('PATCH', base, { disabled: false }, admin)).body.disabled).toBe(false);
      expect((await browse(reader)).status).toBe(200);
      const log = (await call('GET', '/api/audit', undefined, admin)).body as { action: string; detail: string }[];
      expect(log.filter((e) => e.action === 'connection').map((e) => e.detail)).toEqual(expect.arrayContaining(['disable', 'enable']));
    });

    it('réserve la restauration aux administrateurs et la comparaison à qui a les deux connexions', async () => {
      await call('PATCH', `/api/users/${readerId}`, { role: 'editor' }, admin);
      const sql = `/api/connections/${connectionId}/sql`;
      expect((await call('GET', `${sql}/backup/support`, undefined, reader)).body).toEqual({ mode: 'file' });
      expect((await call('POST', `${sql}/restore?db=main`, {}, reader)).status).toBe(403);
      expect((await call('POST', `${sql}/server-backup`, { db: 'main', path: '/tmp/x.bak' }, reader)).status).toBe(403);
      expect((await call('POST', `${sql}/server-backup`, { db: 'main', path: '/tmp/x.bak' }, admin)).body.error).toBe('unsupported_operation');
      expect((await call('POST', `${sql}/server-backup`, { db: 'main', path: 'relatif.bak' }, admin)).body.error).toBe('invalid_input');

      const hidden = (await call('POST', '/api/connections', { name: 'Autre', engine: 'sqlite', file: 'shop.db', userIds: [] }, admin)).body.id;
      const compare = (target: string, cookie: string) =>
        call('GET', `/api/compare?source=${connectionId}&sourceDb=main&target=${target}&targetDb=main`, undefined, cookie);
      expect((await compare(hidden, reader)).status).toBe(404);
      expect((await compare(hidden, admin)).body).toEqual({ differences: [], script: '', truncated: false });
      await call('DELETE', `/api/connections/${hidden}`, undefined, admin);
      await call('PATCH', `/api/users/${readerId}`, { role: 'reader' }, admin);
    });

    it('réserve les requêtes libres d’un lecteur à un compte en lecture seule', async () => {
      const base = `/api/connections/${connectionId}`;
      await call('PATCH', `/api/users/${readerId}`, { role: 'reader' }, admin);
      const run = (text: string, cookie = reader) => call('POST', `${base}/query`, { db: 'main', text }, cookie);

      // SQLite : le fichier est ouvert en lecture seule pour un lecteur.
      expect((await run('select count(*) as n from product')).body.sets[0]).toMatchObject({ columns: ['n'], rows: [[1]] });
      expect((await run('delete from product')).body).toMatchObject({ error: 'database_error' });
      expect((await run(`attach '${path.join(dataDir, 'config.sqlite')}' as c`, admin)).body.error).toBe('forbidden_statement');

      // Sans compte de lecture, un lecteur n'a que le navigateur et le constructeur.
      const pg = { name: 'PG', engine: 'postgres', host: '127.0.0.1', port: 1, username: 'u', password: 'p', userIds: [readerId] };
      const other = (await call('POST', '/api/connections', pg, admin)).body.id;
      expect((await call('POST', `/api/connections/${other}/query`, { db: 'x', text: 'select 1' }, reader)).body.error).toBe('query_forbidden');
      expect((await call('GET', '/api/connections', undefined, reader)).body.map((c: { canQuery: boolean }) => c.canQuery)).toEqual([true, false]);

      const withAccount = { ...pg, readUsername: 'lecture', readPassword: 'secret-lecture' };
      const updated = await call('PUT', `/api/connections/${other}`, withAccount, admin);
      expect(updated.body).toMatchObject({ hasReadPassword: true, readUsername: 'lecture' });
      expect(JSON.stringify(updated.body)).not.toContain('secret-lecture');
      const { password: _, readPassword: __, ...kept } = withAccount;
      expect((await call('PUT', `/api/connections/${other}`, { ...kept, readUsername: 'autre' }, admin)).body.error).toBe('password_required');
      await call('DELETE', `/api/connections/${other}`, undefined, admin);
    });

    it('construit une requête pour un lecteur', async () => {
      const spec = { from: { name: 'product' }, joins: [], columns: [{ table: 0, column: 'label' }], filters: [], sort: [], limit: 10 };
      const res = await call('POST', `/api/connections/${connectionId}/build`, { db: 'main', spec }, reader);
      expect(res.body.sets[0].columns).toEqual(['label']);
      expect(res.body.text).toContain('from "product" t0');
      const star = { ...spec, columns: [{ table: 0, column: '*' }] };
      expect((await call('POST', `/api/connections/${connectionId}/build`, { db: 'main', spec: star }, reader)).body.error).toBe('invalid_input');
    });

    it('produit un rapport entre deux connexions, sous licence et avec les droits', async () => {
      const add = async (name: string, file: string, userIds: string[]) =>
        (await call('POST', '/api/connections', { name, engine: 'sqlite', file, userIds }, admin)).body.id as string;
      const ventes = await add('Ventes', 'ventes.db', [readerId]);
      const regions = await add('Régions', 'regions.db', []);
      const column = (source: number, name: string) => ({ source, column: name, label: name, format: 'auto' });
      const single = {
        sources: [{ connectionId: ventes, db: 'main', name: 'client' }, { connectionId: ventes, db: 'main', name: 'vente' }],
        joins: [{ type: 'inner', on: [{ left: { source: 0, column: 'id' }, right: 'client_id' }] }],
        columns: [column(1, 'montant')],
        filters: [{ source: 1, column: 'jour', op: 'lt', value: '2026-03-01' }],
        groups: [{ ...column(0, 'nom'), dir: 'asc' }],
        measures: [{ ...column(1, 'montant'), fn: 'sum' }],
        sort: [], summaryOnly: false, title: 'Ventes', subtitle: '', footer: '', paper: 'letter', landscape: false, currency: 'CAD',
      };
      const run = (spec: object, cookie: string) => call('POST', '/api/reports/run', { spec }, cookie);
      const res = await run(single, reader);
      expect(res.body.root.values).toEqual(['0.3']);
      expect(res.body.root.groups.map((g: { key: string }) => g.key)).toEqual(['Ana']);

      const federated = {
        ...single,
        sources: [...single.sources, { connectionId: regions, db: 'main', name: 'region' }],
        joins: [...single.joins, { type: 'left', on: [{ left: { source: 0, column: 'id' }, right: 'client' }] }],
        columns: [column(0, 'nom'), column(2, 'region')],
        filters: [],
      };
      // Une connexion non attribuée est refusée, même sous licence.
      expect((await run(federated, reader)).body).toMatchObject({ error: 'report_source_missing' });
      const all = await run(federated, admin);
      expect(all.body.root.values).toEqual(['5.3']);
      expect(all.body.root.groups[1].rows).toEqual([['Bo', null]]);

      await ctx.repo().saveSetting('license', '');
      expect((await run(federated, admin)).status).toBe(402);
      expect((await run(single, admin)).status).toBe(200);
      await ctx.repo().saveSetting('license', testLicense());
      expect((await run({ ...single, joins: [] }, admin)).body.error).toBe('invalid_input');
      expect((await run({ ...single, columns: [column(1, 'absente')] }, admin)).body.error).toBe('invalid_column');

      const saved = (await call('POST', '/api/reports', { name: 'Mensuel', spec: single }, reader)).body;
      expect((await call('PUT', `/api/reports/${saved.id}`, { name: 'Trimestriel', spec: single }, reader)).body.name).toBe('Trimestriel');
      expect((await call('PUT', `/api/reports/${saved.id}`, { name: 'Volé', spec: single }, admin)).status).toBe(404);
      await call('DELETE', `/api/reports/${saved.id}`, undefined, admin);
      expect((await call('GET', '/api/reports', undefined, admin)).body).toEqual([]);
      expect((await call('GET', '/api/reports', undefined, reader)).body.map((r: { name: string }) => r.name)).toEqual(['Trimestriel']);
      await call('DELETE', `/api/reports/${saved.id}`, undefined, reader);
      expect((await call('GET', '/api/reports', undefined, reader)).body).toEqual([]);
      for (const id of [ventes, regions]) await call('DELETE', `/api/connections/${id}`, undefined, admin);
    });

    it('garde un historique borné et des requêtes privées', async () => {
      const base = `/api/connections/${connectionId}`;
      const saved = (await call('POST', `${base}/queries`, { db: 'main', name: 'Produits', text: 'select * from product' }, admin)).body;
      for (let i = 0; i < 103; i++) await call('POST', `${base}/query`, { db: 'main', text: `select ${i}` }, admin);
      const mine = (await call('GET', `${base}/queries`, undefined, admin)).body as { name?: string; text: string; ok?: boolean }[];
      expect(mine.filter((q) => !q.name)).toHaveLength(100);
      expect(mine[0]).toMatchObject({ text: 'select 102', ok: true });
      expect(mine.filter((q) => q.name).map((q) => q.name)).toEqual(['Produits']);

      const theirs = (await call('GET', `${base}/queries`, undefined, reader)).body as { text: string }[];
      expect(theirs.map((q) => q.text)).not.toContain('select * from product');
      await call('DELETE', `${base}/queries/${saved.id}`, undefined, reader);
      expect((await call('GET', `${base}/queries`, undefined, admin)).body.some((q: { id: string }) => q.id === saved.id)).toBe(true);
      await call('DELETE', `${base}/queries/${saved.id}`, undefined, admin);
      expect((await call('GET', `${base}/queries`, undefined, admin)).body.some((q: { id: string }) => q.id === saved.id)).toBe(false);
    });

    it('réserve l’administration selon le rôle, avec aperçu et confirmation', async () => {
      const base = `/api/connections/${connectionId}`;
      await call('PATCH', `/api/users/${readerId}`, { role: 'reader' }, admin);
      const run = (op: object, cookie = admin, extra: object = {}) => call('POST', `${base}/admin`, { db: 'main', op, ...extra }, cookie);
      const column = { name: 'id', type: 'integer', nullable: false, primaryKey: true };
      const create = { kind: 'createTable', name: 'stock', columns: [column, { name: 'label', type: 'text', nullable: true }] };
      const tables = async () => (await call('GET', `${base}/objects?db=main`, undefined, admin)).body.map((o: { name: string }) => o.name);

      expect((await run(create, reader)).status).toBe(403);
      expect((await call('POST', `${base}/import`, { db: 'main', name: 'product', format: 'json', content: '[]' }, reader)).status).toBe(403);

      const preview = await run(create, admin, { preview: true });
      expect(preview.body.statements[0]).toContain('create table "stock"');
      expect(await tables()).not.toContain('stock');
      expect((await run(create)).status).toBe(200);
      expect(await tables()).toContain('stock');

      expect((await run({ kind: 'createUser', username: 'x', password: 'motdepasse' })).body.error).toBe('unsupported_operation');
      const bad = { ...create, name: 'b', columns: [{ ...column, type: 'integer); drop table product; --' }] };
      expect((await run(bad)).body.error).toBe('invalid_input');

      const drop = { kind: 'dropTable', name: 'stock' };
      expect((await run(drop)).body.error).toBe('confirmation_required');
      expect((await run(drop, admin, { confirm: 'product' })).body.error).toBe('confirmation_required');

      // Un éditeur modifie la structure, mais ne touche ni aux bases ni aux comptes.
      await call('PATCH', `/api/users/${readerId}`, { role: 'editor' }, admin);
      expect((await run({ kind: 'dropDatabase', name: 'main' }, reader, { confirm: 'main' })).status).toBe(403);
      expect((await run({ kind: 'createUser', username: 'x', password: 'motdepasse' }, reader)).status).toBe(403);
      expect((await call('GET', `${base}/users?db=main`, undefined, reader)).status).toBe(403);
      expect((await run(drop, reader, { confirm: 'stock' })).status).toBe(200);
      expect(await tables()).not.toContain('stock');

      const log = (await call('GET', '/api/audit?category=data', undefined, admin)).body as { action: string; target: string; detail: string }[];
      expect(log[0]).toMatchObject({ action: 'ddl', target: 'main.stock', detail: 'drop table "stock"' });
    });

    it('importe un CSV exporté, en entier ou pas du tout', async () => {
      const base = `/api/connections/${connectionId}`;
      const send = (content: string, format = 'csv') => call('POST', `${base}/import`, { db: 'main', name: 'product', format, content }, admin);
      const rows = async () => (await call('POST', `${base}/browse`, { db: 'main', name: 'product' }, admin)).body.rows;

      // Le texte neutralisé à l'export retrouve sa valeur ; vide non cité = NULL.
      expect((await send('\uFEFFid,label\r\n10,"\'=1+1, ""a""\r\nb"\r\n11,\r\n12,""\r\n')).body).toEqual({ count: 3 });
      expect((await rows()).slice(1)).toEqual([[10, '=1+1, "a"\r\nb'], [11, null], [12, '']]);

      expect((await send('id,label\n20,a\n10,doublon')).body.error).toBe('invalid_import');
      expect((await send('id,label\n21,a,trop')).body.error).toBe('invalid_import');
      expect((await send('id,inconnue\n22,a')).body.error).toBe('invalid_column');
      expect((await send('{"id":23}', 'json')).body.error).toBe('invalid_import');
      expect(await rows()).toHaveLength(4);
      expect((await send('[{"id":24,"label":{"a":1}},{"id":25}]', 'json')).body).toEqual({ count: 2 });
      expect((await rows()).at(-2)).toEqual([24, '{"a":1}']);

      const log = (await call('GET', '/api/audit?category=data', undefined, admin)).body as { action: string; detail: string }[];
      expect(log[0]).toMatchObject({ action: 'import', detail: 'json, 2' });
    });

    it('décrit une base SQL, et réserve le serveur aux administrateurs', async () => {
      const lite = await call('POST', '/api/connections', { name: 'Vue', engine: 'sqlite', file: 'shop.db', userIds: [] }, admin);
      const url = `/api/connections/${lite.body.id}`;
      const tables = await call('GET', `${url}/tables?db=main`, undefined, admin);
      expect(tables.body).toContainEqual(expect.objectContaining({ name: 'product', kind: 'table', size: null }));
      // SQLite n'a pas de serveur.
      expect((await call('GET', `${url}/server/databases`, undefined, admin)).body.error).toBe('unsupported_operation');

      const pg = { name: 'PG serveur', engine: 'postgres', host: '127.0.0.1', port: 1, username: 'u', password: 'p' };
      const closed = await call('POST', '/api/connections', { ...pg, userIds: [] }, admin);
      const session = reader;
      const base = `/api/connections/${closed.body.id}`;
      expect((await call('GET', `${base}/server/databases`, undefined, session)).status).toBe(404);
      expect((await call('GET', `${base}/tables?db=x`, undefined, session)).status).toBe(404);
      for (const route of ['info', 'sessions']) {
        expect((await call('GET', `${base}/server/${route}`, undefined, session)).status).toBe(403);
      }
      expect((await call('POST', `${base}/server/kill`, { id: '5' }, session)).status).toBe(403);
      expect((await call('POST', `${base}/server/kill`, { id: '5; drop' }, admin)).status).toBe(400);
    });

    it('conserve la configuration après redémarrage', async () => {
      const reopened = await openStore(dataDir, readBootstrap(dataDir, vault)!);
      expect((await reopened.listUsers()).map((u) => u.username)).toEqual(['lea', 'root']);
      expect((await reopened.listConnections())[0]?.userIds).toEqual([readerId]);
      await reopened.close();
    });

    it('coupe les sessions d’un compte désactivé puis supprimé', async () => {
      await call('PATCH', `/api/users/${readerId}`, { disabled: true }, admin);
      expect((await call('GET', '/api/connections', undefined, reader)).status).toBe(401);
      expect((await login('lea')).status).toBe(401);
      await call('DELETE', `/api/users/${readerId}`, undefined, admin);
      expect((await call('GET', '/api/connections', undefined, admin)).body[0].userIds).toEqual([]);
    });

    it('limite les tentatives de connexion', async () => {
      let status = 0;
      for (let i = 0; i < 12; i++) status = (await login('root', 'mauvais')).status;
      expect(status).toBe(429);
    });
  });
});
