import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AdminOp, ColumnSpec, Engine } from '@ologicdb/shared';
import { createAdapter, type Adapter, type ConnectionConfig } from '../src';
import { ORACLE } from './oracle';

const IT = !!process.env.OLOGICDB_IT;
const PASSWORD = 'Test_pass_123';
// Apostrophe et antislash : l'échappement des littéraux doit les conserver.
const USER_PASSWORD = "Us3r'pa\\ss_word";
const base = { host: '127.0.0.1', password: PASSWORD, database: '', file: '', username: '', tls: false, tlsVerify: true, srv: false };
const tmp = mkdtempSync(path.join(tmpdir(), 'ologicdb-admin-'));
new Database(path.join(tmp, 'admin.db')).close();
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const DB = 'ologic_admin';
const sqlTargets: { engine: Engine; config: ConnectionConfig; db: string; schema?: string; text: string }[] = [
  { engine: 'sqlite', config: { ...base, engine: 'sqlite', file: path.join(tmp, 'admin.db') }, db: 'main', text: 'text' },
  { engine: 'postgres', config: { ...base, engine: 'postgres', port: 55432, username: 'postgres' }, db: DB, schema: 'public', text: 'varchar' },
  { engine: 'mysql', config: { ...base, engine: 'mysql', port: 53306, username: 'root' }, db: DB, text: 'varchar' },
  { engine: 'mariadb', config: { ...base, engine: 'mariadb', port: 53307, username: 'root' }, db: DB, text: 'varchar' },
  { engine: 'mssql', config: { ...base, engine: 'mssql', port: 51433, username: 'sa' }, db: DB, schema: 'dbo', text: 'nvarchar' },
  { engine: 'oracle', config: ORACLE, db: DB.toUpperCase(), text: 'varchar2' },
];

const column = (name: string, type: string, extra: Partial<ColumnSpec> = {}): ColumnSpec => ({
  name, type, nullable: true, primaryKey: false, autoIncrement: false, ...extra,
});

const apply = async (adapter: Adapter, db: string, op: AdminOp) => (await adapter.planAdmin(db, op)).execute();
const all = { filters: [], sort: [], limit: 100, offset: 0 };

describe.each(sqlTargets)('administration $engine', ({ engine, config, db, schema, text }) => {
  const enabled = engine === 'sqlite' || IT;
  const adapter = createAdapter(config);
  const server = engine !== 'sqlite';
  const oracle = engine === 'oracle';
  const run = (op: AdminOp) => apply(adapter, db, op);
  const ref = (name: string) => ({ database: db, schema, name });
  const describeTable = (name = 'item') => adapter.describe(ref(name));
  const names = async () => (await adapter.listObjects(db, schema)).map((o) => o.name);
  const rows = async (name = 'item') => {
    const page = await adapter.browse(ref(name), all);
    return page.rows.map((r) => Object.fromEntries(page.columns.map((c, i) => [c.name, r[i]])));
  };

  describe.runIf(enabled)('opérations', () => {
    beforeAll(async () => {
      if (!server) return;
      await apply(adapter, '', { kind: 'dropDatabase', name: db }).catch(() => {});
      await apply(adapter, '', { kind: 'createDatabase', name: DB });
    });
    afterAll(async () => {
      if (!IT || !server) return;
      await apply(adapter, '', { kind: 'dropDatabase', name: db });
      expect(await adapter.listDatabases()).not.toContain(db);
    });

    it('crée une table avec clé automatique et valeurs par défaut', async () => {
      await run({
        kind: 'createTable', schema, name: 'item',
        columns: [
          column('id', 'integer', { nullable: false, primaryKey: true, autoIncrement: engine !== 'sqlite' }),
          column('label', `${text}(50)`, { nullable: false }),
          column('qty', 'integer', { default: { kind: 'value', value: '5' } }),
          column('note', `${text}(40)`, { default: { kind: 'value', value: "l'été \\ fin" } }),
          column('made', engine === 'mssql' ? 'datetime2' : engine === 'sqlite' ? 'text' : 'timestamp', { default: { kind: 'now' } }),
        ],
      });
      await adapter.insert(ref('item'), { values: { label: 'un' } });
      const [row] = await rows();
      expect(row).toMatchObject({ id: 1, label: 'un', qty: 5, note: "l'été \\ fin" });
      expect(row!.made).toBeTruthy();
    });

    it('ajoute, renomme et supprime une colonne', async () => {
      await run({ kind: 'addColumn', schema, name: 'item', column: column('extra', 'integer', { default: { kind: 'value', value: '2' } }) });
      await run({ kind: 'renameColumn', schema, name: 'item', column: 'extra', to: 'bonus' });
      expect((await describeTable()).columns.map((c) => c.name)).toContain('bonus');
      await run({ kind: 'dropColumn', schema, name: 'item', column: 'bonus' });
      expect((await describeTable()).columns.map((c) => c.name)).not.toContain('bonus');
    });

    it.runIf(server)('modifie une colonne sans perdre ce qui n’est pas demandé', async () => {
      await run({ kind: 'alterColumn', schema, name: 'item', column: 'qty', type: oracle ? 'number(38)' : 'bigint' });
      let qty = (await describeTable()).columns.find((c) => c.name === 'qty')!;
      expect(qty.type).toMatch(oracle ? /INTEGER|NUMBER\(38\)/ : /bigint/);
      expect(qty.default).toContain('5');
      expect(qty.nullable).toBe(true);

      await run({ kind: 'alterColumn', schema, name: 'item', column: 'note', type: `${text}(60)` });
      await run({ kind: 'alterColumn', schema, name: 'item', column: 'note', nullable: false });
      const note = (await describeTable()).columns.find((c) => c.name === 'note')!;
      expect(note.type).toMatch(/60/);
      expect(note.nullable).toBe(false);
      await adapter.insert(ref('item'), { values: { label: 'deux' } });
      expect((await rows())[1]).toMatchObject({ note: "l'été \\ fin" });

      await run({ kind: 'alterColumn', schema, name: 'item', column: 'qty', default: { kind: 'value', value: '7' }, nullable: false });
      await adapter.insert(ref('item'), { values: { label: 'trois' } });
      expect(Number((await rows())[2]!.qty)).toBe(7);
      await run({ kind: 'alterColumn', schema, name: 'item', column: 'qty', default: null });
      qty = (await describeTable()).columns.find((c) => c.name === 'qty')!;
      expect(qty.default).toBeNull();
      // La numérotation automatique survit à une modification de la colonne.
      await run({ kind: 'alterColumn', schema, name: 'item', column: 'id', type: 'integer', nullable: false }).catch((err) => {
        // PostgreSQL et MSSQL peuvent refuser de modifier une clé : elle reste alors intacte.
        expect(engine, String(err)).toBe('mssql');
      });
      await adapter.insert(ref('item'), { values: { label: 'quatre', qty: 1 } });
      expect((await rows()).at(-1)!.id).toBe(4);
    });

    it('crée et supprime un index', async () => {
      await run({ kind: 'createIndex', schema, name: 'item', index: 'ix_label', unique: true, columns: [{ name: 'label', dir: 'desc' }] });
      expect((await describeTable()).indexes).toContainEqual(expect.objectContaining({ name: 'ix_label', unique: true }));
      await expect(adapter.insert(ref('item'), { values: { label: 'un' } })).rejects.toThrow();
      await run({ kind: 'dropIndex', schema, name: 'item', index: 'ix_label' });
      expect((await describeTable()).indexes.map((i) => i.name)).not.toContain('ix_label');
    });

    it('crée et supprime une vue, sans exécuter une seconde instruction cachée', async () => {
      await run({ kind: 'createView', schema, name: 'item_view', definition: oracle ? 'select "id", "label" from "item";' : 'select id, label from item;' });
      expect((await adapter.listObjects(db, schema)).find((o) => o.name === 'item_view')?.kind).toBe('view');
      await run({ kind: 'dropView', schema, name: 'item_view' });
      expect(await names()).not.toContain('item_view');
    });

    it('importe tout ou rien', async () => {
      const before = (await rows()).length;
      const good = Array.from({ length: 1200 }, (_, i) => ({ id: 1000 + i, label: `l${i}`, qty: i, note: 'n' }));
      // La dernière ligne reprend un identifiant : rien ne doit rester.
      await expect(adapter.importRows(ref('item'), [...good, { ...good[0]!, label: 'doublon' }])).rejects.toMatchObject({ code: 'invalid_import' });
      expect((await rows()).length).toBe(before);
      expect(await adapter.importRows(ref('item'), good)).toBe(1200);
      expect(await adapter.count(ref('item'), [])).toBe(before + 1200);
      await expect(adapter.importRows(ref('item'), [{ 'label) values (1); --': 1 }])).rejects.toMatchObject({ code: 'invalid_column' });
    });

    it('vide, renomme et supprime une table', async () => {
      await run({ kind: 'truncateTable', schema, name: 'item' });
      expect(await rows()).toEqual([]);
      await run({ kind: 'renameTable', schema, name: 'item', to: 'article' });
      expect(await names()).toEqual(['article']);
      await run({ kind: 'dropTable', schema, name: 'article' });
      expect(await names()).toEqual([]);
    });

    it.runIf(server)('gère un compte : droits en lecture, en écriture, puis retrait', async () => {
      // Oracle met les noms de compte en majuscules.
      const username = oracle ? 'OLOGIC_U' : 'ologic_u';
      const account = { username, host: engine === 'mysql' || engine === 'mariadb' ? '%' : undefined };
      await apply(adapter, db, { kind: 'dropUser', ...account }).catch(() => {});
      await run({ kind: 'createTable', schema, name: 'secret', columns: [column('id', 'integer')] });

      const plan = await adapter.planAdmin(db, { kind: 'createUser', ...account, password: USER_PASSWORD });
      expect(plan.statements.join()).toContain('***');
      expect(plan.statements.join()).not.toContain('Us3r');
      await plan.execute();
      expect((await adapter.listUsers(db)).map((u) => u.username)).toContain(username);

      // MySQL 8 n'authentifie un compte jamais vu que sur un canal chiffré.
      const tls = engine === 'mysql' ? { tls: true, tlsVerify: false } : {};
      const as = (password = USER_PASSWORD) => createAdapter({ ...config, ...tls, username, password, database: engine === 'mssql' ? db : oracle ? config.database : '' });
      const read = () => as().browse(ref('secret'), all);
      const write = () => as().insert(ref('secret'), { values: { id: 1 } });

      await run({ kind: 'grant', ...account, level: 'read' });
      await read();
      await expect(write()).rejects.toThrow();
      await run({ kind: 'grant', ...account, level: 'write' });
      await write();
      // Redescendre en lecture doit retirer l'écriture.
      await run({ kind: 'grant', ...account, level: 'read' });
      await expect(write()).rejects.toThrow();
      await run({ kind: 'grant', ...account, level: 'all' });
      await write();
      await run({ kind: 'revoke', ...account });
      await expect(read()).rejects.toThrow();

      await run({ kind: 'setPassword', ...account, password: 'Autre_mot_2passe' });
      await expect(as().test()).rejects.toThrow();
      await run({ kind: 'dropUser', ...account });
      expect((await adapter.listUsers(db)).map((u) => u.username)).not.toContain(username);
      await run({ kind: 'dropTable', schema, name: 'secret' });
    });
  });
});

describe.runIf(IT)('administration mongodb', () => {
  const config: ConnectionConfig = { ...base, engine: 'mongodb', port: 57017, username: 'root' };
  const adapter = createAdapter(config);
  const run = (op: AdminOp) => apply(adapter, DB, op);
  const ref = (name: string) => ({ database: DB, name });
  const names = async () => (await adapter.listObjects(DB)).map((o) => o.name);
  const cleanup = async () => {
    const client = new MongoClient(`mongodb://root:${PASSWORD}@127.0.0.1:57017/?authSource=admin&directConnection=true`);
    await client.db(DB).dropDatabase();
    await client.db('admin').command({ dropUser: 'ologic_u' }).catch(() => {});
    await client.close();
  };
  beforeAll(cleanup);
  afterAll(cleanup);

  it('gère bases, collections, index et vues', async () => {
    await run({ kind: 'createDatabase', name: DB, collection: 'item' });
    expect(await adapter.listDatabases()).toContain(DB);
    await run({ kind: 'createIndex', name: 'item', index: 'ix_label', unique: true, columns: [{ name: 'label', dir: 'asc' }] });
    expect((await adapter.describe(ref('item'))).indexes).toContainEqual(expect.objectContaining({ name: 'ix_label', unique: true }));

    expect(await adapter.importRows(ref('item'), [{ document: '{"label":"a","at":{"$date":"2026-01-02T00:00:00Z"}}' }, { label: 'b', qty: '3', note: null }])).toBe(2);
    const page = await adapter.browse(ref('item'), all);
    expect(page.documents![0]).toContain('$date');
    expect(JSON.parse(page.documents![1]!)).toMatchObject({ label: 'b', qty: 3 });
    await expect(adapter.importRows(ref('item'), [{ document: '{"label":"c"}' }, { document: '{"label":"a"}' }])).rejects.toMatchObject({
      code: 'invalid_import', detail: expect.stringContaining('1 inserted'),
    });

    await run({ kind: 'createView', name: 'cheap', source: 'item', definition: '[{"$match":{"qty":{"$lt":5}}}]' });
    expect((await adapter.browse(ref('cheap'), all)).rows).toHaveLength(1);
    await run({ kind: 'dropView', name: 'cheap' });
    await run({ kind: 'dropIndex', name: 'item', index: 'ix_label' });
    await run({ kind: 'truncateTable', name: 'item' });
    expect(await adapter.count(ref('item'), [])).toBe(0);
    await run({ kind: 'renameTable', name: 'item', to: 'article' });
    await run({ kind: 'createTable', name: 'autre', columns: [] });
    expect(await names()).toEqual(['article', 'autre']);
    await run({ kind: 'dropTable', name: 'autre' });
    expect(await names()).toEqual(['article']);
    await expect(adapter.planAdmin(DB, { kind: 'addColumn', name: 'article', column: column('x', 'int') })).rejects.toMatchObject({ code: 'unsupported_operation' });
  });

  it('gère un compte et ses droits sur la base', async () => {
    const plan = await adapter.planAdmin(DB, { kind: 'createUser', username: 'ologic_u', password: USER_PASSWORD });
    expect(plan.statements.join()).not.toContain('Us3r');
    await plan.execute();
    const as = () => createAdapter({ ...config, username: 'ologic_u', password: USER_PASSWORD });
    const read = () => as().browse(ref('article'), all);
    const write = () => as().insert(ref('article'), { document: '{"label":"z"}' });

    await run({ kind: 'grant', username: 'ologic_u', level: 'read' });
    await read();
    await expect(write()).rejects.toThrow();
    await run({ kind: 'grant', username: 'ologic_u', level: 'write' });
    await write();
    expect((await adapter.listUsers(DB)).find((u) => u.username === 'ologic_u')?.details).toBe(`readWrite@${DB}`);
    await run({ kind: 'revoke', username: 'ologic_u' });
    await expect(read()).rejects.toThrow();
    await run({ kind: 'dropUser', username: 'ologic_u' });
    await run({ kind: 'dropDatabase', name: DB });
    expect(await adapter.listDatabases()).not.toContain(DB);
  });
});

const SLEEP: Partial<Record<Engine, string>> = {
  postgres: 'select pg_sleep(8)',
  mysql: 'select sleep(8)',
  mariadb: 'select sleep(8)',
  mssql: "waitfor delay '00:00:08'",
  // Un calcul long, repéré par son commentaire : `dbms_session.sleep` ne s'interrompt pas.
  oracle: 'select /* sleep */ count(*) from (select level from dual connect by level <= 100000), (select level from dual connect by level <= 100000)',
};

describe.each(sqlTargets)('vue d’ensemble $engine', ({ engine, config, db, schema }) => {
  const server = engine !== 'sqlite';
  const oracle = engine === 'oracle';
  // Oracle met les noms de schéma et de compte en majuscules.
  const cased = (text: string) => (oracle ? text.toUpperCase() : text);
  const name = server ? cased('ologic_overview') : db;
  const reader = cased('ologic_overview_u');
  const adapter = createAdapter(config);
  const host = engine === 'mysql' || engine === 'mariadb' ? '%' : undefined;

  describe.runIf(!server || IT)('lecture', () => {
    const clean = async () => {
      if (!server) return;
      await apply(adapter, '', { kind: 'dropDatabase', name }).catch(() => {});
      await apply(adapter, name, { kind: 'dropUser', username: reader, host }).catch(() => {});
    };
    beforeAll(async () => {
      await clean();
      if (server) await apply(adapter, '', { kind: 'createDatabase', name });
      await apply(adapter, name, { kind: 'createTable', schema, name: 'mesure', columns: [column('id', 'integer', { nullable: false, primaryKey: true })] });
      await apply(adapter, name, { kind: 'createView', schema, name: 'mesure_vue', definition: oracle ? 'select "id" from "mesure"' : 'select id from mesure' });
      await adapter.insert({ database: name, schema, name: 'mesure' }, { values: { id: 1 } });
    });
    afterAll(clean);

    it('liste les tables et les vues avec leurs tailles', async () => {
      const found = await adapter.tableStats!(name);
      const table = found.find((o) => o.name === 'mesure')!;
      expect(table).toMatchObject({ kind: 'table', ...(schema ? { schema } : {}) });
      // PostgreSQL et InnoDB n'ont qu'une estimation, absente ou en retard sur une table neuve.
      if (engine === 'sqlite' || engine === 'mssql') expect(table.rows).toBe(1);
      if (server) expect(table.size).toBeGreaterThan(0);
      else expect(table.size).toBeNull();
      expect(found.find((o) => o.name === 'mesure_vue')).toMatchObject({ kind: 'view', rows: null, size: null });
    });

    it.runIf(server)('décrit le serveur et ses bases', async () => {
      const databases = await adapter.server!.databases();
      const created = databases.find((d) => d.name === name)!;
      expect(created).toMatchObject({ tables: 1, system: false });
      expect(created.size).toBeGreaterThan(0);
      expect(databases.some((d) => d.system)).toBe(true);
      const info = await adapter.server!.info();
      expect(info.version).toMatch(/^\d+\./);
      expect(info.uptime).toBeGreaterThanOrEqual(0);
      expect(info.connections).toBeGreaterThanOrEqual(1);
      expect(info.maxConnections).toBeGreaterThan(1);
    });

    it.runIf(server)('reste lisible avec un compte sans droits particuliers', async () => {
      await apply(adapter, name, { kind: 'createUser', username: reader, host, password: USER_PASSWORD });
      // TLS : sans lui, MySQL 8 refuse la première authentification d'un compte neuf.
      const tls = engine === 'mysql' ? { tls: true, tlsVerify: false } : {};
      const limited = createAdapter({ ...config, ...tls, username: reader, password: USER_PASSWORD });
      await expect(limited.server!.databases()).resolves.toBeInstanceOf(Array);
      await expect(limited.server!.info()).resolves.toHaveProperty('version');
      // SQL Server refuse la liste plutôt que de la tronquer : son message est montré tel quel.
      if (engine === 'mssql') await expect(limited.server!.sessions()).rejects.toThrow(/permission/i);
      else if (oracle) await expect(limited.server!.sessions()).rejects.toThrow(/ORA-00942/);
      else await expect(limited.server!.sessions()).resolves.toBeInstanceOf(Array);
    });

    it.runIf(server)('montre une requête en cours et l’interrompt', async () => {
      const started = Date.now();
      const running = adapter.runQuery(name, SLEEP[engine]!, { maxRows: 10 }).catch(() => {});
      const find = async () => (await adapter.server!.sessions()).find((s) => /sleep|waitfor/i.test(s.query) && s.database === name);
      const session = await expect.poll(find, { timeout: 5000 }).toBeTruthy().then(find);
      expect(session).toMatchObject({ id: expect.stringMatching(/^\d+$/), user: expect.any(String) });
      await adapter.server!.kill(session!.id);
      await running;
      expect(Date.now() - started).toBeLessThan(7000);
      await expect(adapter.server!.kill('1; select 1')).rejects.toThrow('invalid_query');
    });
  });
});
