import { createWriteStream, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Binary, Decimal128, Double, Int32, Long, MongoClient, ObjectId } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { groupCollections, sortCollections, type BulkChange, type CollectionOptions } from '@ologicdb/shared/model';
import { closeMongoClients, createAdapter, mongoToolsVersion, type Adapter, type ConnectionConfig } from '../src';
import { toolUri } from '../src/mongodb/backup';
import { parse, stringify } from '../src/mongodb/ejson';

const IT = !!process.env.OLOGICDB_IT;
const PASSWORD = 'Test_pass_123';
const base = { engine: 'mongodb' as const, host: '127.0.0.1', username: '', password: '', database: '', file: '', tls: false, tlsVerify: true, srv: false };
const DB = 'ologic_module';
/** Dossier de mongodump et mongorestore ; sinon, ceux du PATH. Sans eux, la sauvegarde n'est pas testée. */
const TOOLS = process.env.OLOGICDB_MONGO_TOOLS;
const VERSION = IT ? await mongoToolsVersion(TOOLS) : null;

const typed = () => ({
  _id: new ObjectId('65a000000000000000000001'),
  date: new Date('2026-01-02T03:04:05.006Z'),
  old: new Date('1900-01-01T00:00:00Z'),
  big: Long.fromString('9007199254740993'),
  small: Long.fromNumber(5),
  int: new Int32(5),
  real: new Double(5),
  half: new Double(1.5),
  decimal: Decimal128.fromString('1234567890.000000000123'),
  binary: new Binary(Buffer.from([0, 1, 2, 255])),
});

describe('extended JSON', () => {
  it('garde chaque type à l’aller-retour', () => {
    const text = stringify(typed());
    expect(text).toContain('"9007199254740993"');
    expect(stringify(parse(text))).toBe(text);
    const read = parse(text) as ReturnType<typeof typed>;
    // `bson` existe en ESM et en CommonJS : on compare les étiquettes, pas les classes.
    expect([read.big, read.small, read.real, read.int].map((v) => (v as unknown as { _bsontype: string })._bsontype)).toEqual(['Long', 'Long', 'Double', 'Int32']);
  });
  it('refuse d’arrondir un entier écrit sans enveloppe', () => {
    expect(() => parse('{"n": 9007199254740993}')).toThrow('$numberLong');
    expect(parse('{"s": "9007199254740993", "r": 1e300}')).toBeTruthy();
  });
});

describe('URI passée aux outils', () => {
  it('encode les identifiants et retire la base du chemin', () => {
    expect(toolUri({ ...base, username: 'a@b', password: 'p:/?#', database: 'admin', port: 27017 })).toBe(
      'mongodb://a%40b:p%3A%2F%3F%23@127.0.0.1:27017/?authSource=admin&directConnection=true',
    );
    expect(toolUri({ ...base, uri: 'mongodb://u:s%40cret@h1,h2/appli?tls=true' })).toBe('mongodb://u:s%40cret@h1,h2/?tls=true&authSource=appli');
    // Le compte de lecture remplace les identifiants de l'URI.
    expect(toolUri({ ...base, uri: 'mongodb+srv://u:x@c.example.net/?authSource=admin', username: 'lecteur', password: 'y' })).toBe(
      'mongodb+srv://lecteur:y@c.example.net/?authSource=admin',
    );
  });
});

const targets: { name: string; config: ConnectionConfig; url: string }[] = [
  {
    name: 'serveur autonome',
    config: { ...base, port: 57017, username: 'root', password: PASSWORD },
    url: `mongodb://root:${PASSWORD}@127.0.0.1:57017/?authSource=admin&directConnection=true`,
  },
  { name: 'jeu de répliques', config: { ...base, port: 57018 }, url: 'mongodb://127.0.0.1:57018/?directConnection=true' },
];

describe.runIf(IT).each(targets)('mongodb, $name', ({ config, url }) => {
  const client = new MongoClient(url);
  const adapter = createAdapter(config);
  const ref = { database: DB, name: 'types' };
  const all = { filters: [], sort: [], limit: 10, offset: 0 };

  beforeAll(async () => {
    const db = client.db(DB);
    await db.dropDatabase();
    await db.collection<ReturnType<typeof typed>>('types').insertOne(typed());
    await db.command({ create: 'v1', viewOn: 'types', pipeline: [] });
    await db.command({ create: 'v2', viewOn: 'v1', pipeline: [] });
    await db.createCollection('journal', { capped: true, size: 4096 });
    await db.createCollection('mesures', { timeseries: { timeField: 't' } });
    await db.collection('photos.files').insertOne({});
    await db.collection('photos.chunks').insertOne({});
  });
  afterAll(async () => {
    await client.db(DB).dropDatabase();
    await client.close();
    await closeMongoClients();
  });

  it('liste les collections avec leurs options', async () => {
    const { collections, restricted } = await adapter.documents!.collections(DB);
    expect(restricted).toBe(false);
    const byName = Object.fromEntries(collections.map((c) => [c.name, c]));
    expect(byName.v2).toMatchObject({ type: 'view', options: { viewOn: 'v1' } });
    expect(byName.journal).toMatchObject({ capped: true });
    expect(byName.mesures).toMatchObject({ type: 'timeseries' });
    const roots = groupCollections(sortCollections(collections.filter((c) => !c.name.startsWith('system.'))));
    expect(roots.map((r) => r.name)).toEqual(['journal', 'mesures', 'photos', 'types']);
  });

  it('accepte une URI à la place de l’hôte', async () => {
    const byUri = createAdapter({ ...base, host: '', uri: url });
    expect(await byUri.test()).toMatch(/^7\./);
    expect(await byUri.listDatabases()).toContain(DB);
  });

  it('modifie un document sans changer ses types', async () => {
    const page = await adapter.browse(ref, all);
    const original = page.documents![0]!;
    await adapter.update(ref, { key: page.rowKeys[0]!, original, document: original });
    await adapter.update(ref, { key: page.rowKeys[0]!, original, document: original.replace('"5"', '"6"') });
    const stored = await client.db(DB).collection('types').findOne({}, { promoteValues: false });
    expect(stringify(stored)).toBe(stringify({ ...typed(), small: Long.fromNumber(6) }));
  });

  it('distingue deux Long voisins au-delà de 2^53', async () => {
    const collection = client.db(DB).collection('types');
    const page = await adapter.browse(ref, all);
    const original = page.documents![0]!;
    await collection.updateOne({}, { $set: { big: Long.fromString('9007199254740992') } });
    await expect(adapter.update(ref, { key: page.rowKeys[0]!, original, document: original })).rejects.toMatchObject({ code: 'conflict' });
  });

  const items = { database: DB, name: 'items' };
  const user = { admin: false, write: false };
  const read = (query: Partial<{ filter: string; sort: { field: string; dir: 'asc' | 'desc' }[]; limit: number; offset: number; after: string }>) =>
    adapter.documents!.find(items, { filter: '', sort: [], limit: 4, offset: 0, ...query }, user);
  const ids = (docs: string[]) => docs.map((d) => stringify((parse(d) as { _id: unknown })._id, undefined));

  it('pagine par position, avec des _id de tous types', async () => {
    await client.db(DB).collection<{ _id: unknown }>('items').insertMany(
      [1, 2, 'a', 'b', new ObjectId(), { k: 1 }, 3, Long.fromString('9007199254740993'), 'c', new ObjectId()].map((_id) => ({ _id: _id as never })),
    );
    for (const dir of ['asc', 'desc'] as const) {
      const sort = [{ field: '_id', dir }];
      const everything = ids((await read({ sort, limit: 50 })).documents);
      const paged: string[] = [];
      let after: string | undefined;
      for (let offset = 0; offset < 10; offset += 4) {
        const page = await read({ sort, offset, after });
        paged.push(...ids(page.documents));
        after = page.next;
      }
      expect(everything).toHaveLength(10);
      expect(paged).toEqual(everything);
    }
    // La position prime : l'offset n'est qu'un repli.
    const first = await read({});
    expect(ids((await read({ after: first.next, offset: 0 })).documents)).toEqual(ids((await read({ offset: 4 })).documents));
    // Ni curseur avec un filtre ou un autre tri.
    expect((await read({ filter: '{"_id": {"$exists": true}}' })).next).toBeUndefined();
    expect((await read({ sort: [{ field: 'x', dir: 'asc' }] })).next).toBeUndefined();
    // Sur une vue, sans index : repli sur le comptage.
    const view = await adapter.documents!.find({ database: DB, name: 'v1' }, { filter: '', sort: [], limit: 1, offset: 0, after: first.next }, user);
    expect(view.documents).toHaveLength(1);
  });

  it('filtre, trie sur plusieurs champs et compte', async () => {
    const page = await read({ filter: '{"_id": {"$type": "string"}}', sort: [{ field: '_id', dir: 'desc' }] });
    expect(ids(page.documents)).toEqual(['"c"', '"b"', '"a"']);
    expect(await adapter.documents!.countMatching(items, '', user)).toBe(10);
    expect(await adapter.documents!.countMatching(items, '{"_id": "a"}', user)).toBe(1);
    expect(await adapter.documents!.countMatching({ database: DB, name: 'v1' }, '', user)).toBe(1);
    await expect(read({ filter: '[1]' })).rejects.toMatchObject({ code: 'invalid_query' });
  });

  it('réserve l’exécution de code aux administrateurs, même imbriquée', async () => {
    for (const filter of ['{"$where": "true"}', '{"$or": [{"a": 1}, {"$expr": {"$function": {"body": "1", "args": [], "lang": "js"}}}]}']) {
      await expect(read({ filter })).rejects.toMatchObject({ code: 'forbidden_statement' });
      await expect(adapter.documents!.countMatching(items, filter, user)).rejects.toMatchObject({ code: 'forbidden_statement' });
      await expect(adapter.documents!.page(items, { filter, sort: [] }, 10, user)).rejects.toMatchObject({ code: 'forbidden_statement' });
    }
    expect((await adapter.documents!.find(items, { filter: '{"$where": "true"}', sort: [], limit: 20, offset: 0 }, { admin: true, write: false })).documents).toHaveLength(10);
  });

  it('abrège un document trop gros et interdit de le modifier', async () => {
    await client.db(DB).collection('gros').insertOne({ texte: 'x'.repeat(1_100_000), n: 1 });
    const page = await adapter.documents!.find({ database: DB, name: 'gros' }, { filter: '', sort: [], limit: 5, offset: 0 }, user);
    expect(page.documents[0]!.length).toBeLessThan(2000);
    expect(page.keys).toEqual([null]);
  });

  it('donne statistiques, détails et champs', async () => {
    const { collections, truncated } = await adapter.documents!.stats(DB);
    expect(truncated).toBe(false);
    const byName = Object.fromEntries(collections.map((c) => [c.name, c]));
    expect(byName.items!.stats).toMatchObject({ count: 10, indexes: 1 });
    expect(byName.v1!.stats).toBeNull();
    expect(byName.mesures!.stats).not.toBeNull();
    const view = await adapter.documents!.info({ database: DB, name: 'v2' });
    expect(view).toMatchObject({ type: 'view', viewOn: 'v1', stats: null });
    expect(JSON.parse(view.pipeline!)).toEqual([]);
    expect(await adapter.documents!.info({ database: DB, name: 'journal' })).toMatchObject({ capped: true });
    const fields = await adapter.documents!.fields(ref);
    expect(fields).toContainEqual({ path: 'big', types: ['Long'] });
    expect(fields).toContainEqual({ path: 'real', types: ['number'] });
    expect((await adapter.documents!.databases()).find((d) => d.name === DB)!.collections).toBeGreaterThan(5);
  });

  it('refuse de supprimer les bases système', async () => {
    for (const name of ['admin', 'local', 'config']) {
      await expect(adapter.planAdmin(name, { kind: 'dropDatabase', name })).rejects.toMatchObject({ code: 'forbidden_statement' });
    }
  });

  const edit = { database: DB, name: 'edition' };
  const editor = { admin: false, write: true };
  const raw = () => client.db(DB).collection<{ _id: unknown; [k: string]: unknown }>('edition').find({}, { promoteValues: false }).sort({ n: 1 }).toArray();
  const list = () => adapter.browse(edit, all);
  const run = (op: Parameters<Adapter['planAdmin']>[1], rights = editor) => adapter.planAdmin(DB, op, rights).then((p) => p.execute());

  it('recrée un document dont l’_id change, et le remet si l’insertion échoue', async () => {
    const collection = client.db(DB).collection<{ _id: unknown; [k: string]: unknown }>('edition');
    await collection.insertMany([{ _id: 'a' as never, n: 1, big: Long.fromString('9007199254740993') }, { _id: 'b' as never, n: 2, code: 'pris' }]);
    await collection.createIndex({ code: 1 }, { unique: true, sparse: true });
    const before = stringify(await raw());

    let page = await list();
    const original = page.documents![0]!;
    const renamed = original.replace('"a"', '"z"');
    await expect(adapter.update(edit, { key: page.rowKeys[0]!, original, document: renamed })).rejects.toMatchObject({ code: 'not_editable' });
    // _id déjà pris, puis contrainte d'unicité : rien n'est perdu.
    for (const document of [original.replace('"a"', '"b"'), renamed.replace('"n": 1', '"n": 1, "code": "pris"')]) {
      await expect(adapter.update(edit, { key: page.rowKeys[0]!, original, document, changeId: true })).rejects.toThrow(/duplicate key/);
      expect(stringify(await raw())).toBe(before);
    }
    await adapter.update(edit, { key: page.rowKeys[0]!, original, document: renamed, changeId: true });
    expect(stringify(await raw())).toBe(before.replace('"a"', '"z"'));
    page = await list();
    expect(page.rows).toHaveLength(2);
  });

  it('modifie et supprime une sélection de documents', async () => {
    const keys = (await list()).rowKeys.map((k) => k!);
    expect(await adapter.documents!.modify(edit, keys, { set: { path: 'lieu.ville', value: '"Lyon"' } })).toBe(2);
    expect(await adapter.documents!.modify(edit, keys.slice(0, 1), { set: { path: 'prix', value: '{"$numberDecimal": "1.50"}' } })).toBe(1);
    expect(await adapter.documents!.modify(edit, keys, { unset: 'code' })).toBe(2);
    const docs = await raw();
    expect(docs.map((d) => d.lieu)).toEqual([{ ville: 'Lyon' }, { ville: 'Lyon' }]);
    expect(stringify(docs.find((d) => d._id === 'b')!.prix)).toContain('$numberDecimal');
    expect(docs[1]).not.toHaveProperty('code');
    for (const path of ['_id', '_id.a', '$x', 'a..b']) {
      expect(() => adapter.documents!.modify(edit, keys, { unset: path })).toThrow(expect.objectContaining({ code: 'invalid_column' }));
    }
    // Une expression régulière en guise d'_id désignerait toute la collection.
    expect(() => adapter.documents!.removeMany(edit, [{ _id: '{"v": {"$regularExpression": {"pattern": ".", "options": ""}}}' }])).toThrow(
      expect.objectContaining({ code: 'not_editable' }),
    );
    expect(await adapter.documents!.removeMany(edit, keys)).toBe(2);
    expect(await raw()).toEqual([]);
  });

  it('agrège, en refusant d’écrire sans le droit même en profondeur', async () => {
    const aggregate = (pipeline: string, user = { admin: false, write: false }, limit = 3) => adapter.documents!.aggregate(items, pipeline, { limit }, user);
    const result = await aggregate('[{"$sort": {"_id": 1}}]');
    expect(result.documents).toHaveLength(3);
    expect(result.truncated).toBe(true);
    for (const pipeline of [
      '[{"$out": "copie"}]',
      '[{"$facet": {"a": [{"$merge": {"into": "copie"}}]}}]',
      '[{"$lookup": {"from": "items", "pipeline": [{"$merge": "copie"}], "as": "x"}}]',
      '[{"$unionWith": {"coll": "items", "pipeline": [{"$match": {"$where": "true"}}]}}]',
    ]) {
      await expect(aggregate(pipeline)).rejects.toMatchObject({ code: 'forbidden_statement' });
    }
    await expect(aggregate('{"$match": {}}')).rejects.toMatchObject({ code: 'invalid_query' });
    expect((await aggregate('[{"$out": "copie"}]', editor)).documents).toEqual([]);
    expect(await client.db(DB).collection('copie').countDocuments()).toBe(10);
  });

  it('applique les mêmes règles aux requêtes saisies', async () => {
    const query = (q: object, rights?: { admin: boolean; write: boolean }) => adapter.runQuery(DB, JSON.stringify(q), { maxRows: 5, rights });
    const merge = { collection: 'items', aggregate: [{ $merge: { into: 'copie' } }] };
    await expect(query(merge)).rejects.toMatchObject({ code: 'forbidden_statement' });
    await expect(query({ command: { aggregate: 'items', pipeline: [{ $out: 'x' }], cursor: {} } })).rejects.toMatchObject({ code: 'forbidden_statement' });
    await expect(query({ collection: 'items', find: { $where: 'true' } }, editor)).rejects.toMatchObject({ code: 'forbidden_statement' });
    await expect(query({ command: { mapReduce: 'items' } }, editor)).rejects.toMatchObject({ code: 'forbidden_statement' });
    await query(merge, editor);
    for (const database of ['admin', 'local', 'config']) {
      await expect(adapter.runQuery(database, '{"command": {"dropDatabase": 1}}', { maxRows: 1, rights: { admin: true, write: true } })).rejects.toMatchObject({ code: 'forbidden_statement' });
    }
  });

  it('crée, décrit et supprime les index', async () => {
    await run({ kind: 'createIndex', name: 'edition', index: 'quand_1', columns: [{ name: 'quand', dir: 'asc' }], unique: false, ttl: 3600 });
    await run({
      kind: 'createIndex', name: 'edition', index: 'actifs', columns: [{ name: 'a', dir: 'desc' }], unique: false, sparse: false,
      options: '{"partialFilterExpression": {"actif": true}}',
    });
    const indexes = await adapter.documents!.indexes(edit);
    expect(indexes.find((i) => i.name === 'quand_1')).toMatchObject({ keys: [['quand', 1]], ttl: 3600 });
    expect(indexes.find((i) => i.name === 'actifs')!.options).toContain('partialFilterExpression');
    for (const index of ['_id_', '*']) {
      await expect(adapter.planAdmin(DB, { kind: 'dropIndex', name: 'edition', index })).rejects.toMatchObject({ code: 'forbidden_statement' });
    }
    await run({ kind: 'dropIndex', name: 'edition', index: 'actifs' });
    expect((await adapter.documents!.indexes(edit)).map((i) => i.name)).not.toContain('actifs');
  });

  it('modifie le pipeline et la source d’une vue', async () => {
    await run({ kind: 'createView', name: 'vue_modif', source: 'items', definition: '[]' });
    await run({ kind: 'updateView', name: 'vue_modif', source: 'types', definition: '[{"$limit": 1}]' });
    expect(await adapter.documents!.info({ database: DB, name: 'vue_modif' })).toMatchObject({ viewOn: 'types' });
    const where = '[{"$match": {"$where": "true"}}]';
    await expect(run({ kind: 'updateView', name: 'vue_modif', source: 'types', definition: where })).rejects.toMatchObject({ code: 'forbidden_statement' });
    await expect(run({ kind: 'createView', name: 'autre', source: 'types', definition: where })).rejects.toMatchObject({ code: 'forbidden_statement' });
  });

  it('modifie et supprime en lot, sur un filtre', async () => {
    const lot = { database: DB, name: 'lot' };
    const rows = client.db(DB).collection('lot');
    await rows.insertMany([{ n: 1, t: ' Ab ', tags: ['x'] }, { n: 2, t: 'cd' }, { n: 3 }]);
    const user = { admin: false, write: true };
    const apply = async (change: BulkChange | undefined, filter = '') => {
      const progress: number[] = [];
      const { count } = await adapter.documents!.affected(lot, { filter }, change, user);
      const done = await adapter.documents!.batch(lot, { filter }, change, user, { signal: new AbortController().signal, progress: (d) => progress.push(d) });
      expect(done).toBe(count);
      return done;
    };
    expect(await apply({ op: 'trim', field: 't' })).toBe(2);
    expect(await apply({ op: 'upper', field: 't' })).toBe(2);
    expect(await apply({ op: 'default', field: 't', value: '"?"' })).toBe(1);
    expect(await apply({ op: 'inc', field: 'n', value: '10' }, '{"n": {"$gt": 1}}')).toBe(2);
    expect(await apply({ op: 'convert', field: 'n', type: 'string' })).toBe(3);
    expect(await apply({ op: 'copy', field: 'n', to: 'm' })).toBe(3);
    expect(await apply({ op: 'rename', field: 'm', to: 'k' })).toBe(3);
    expect(await apply({ op: 'push', field: 'tags', value: '"y"' })).toBe(3);
    expect(await apply({ op: 'pull', field: 'tags', value: '"x"' })).toBe(3);
    expect((await rows.find({}, { projection: { _id: 0 } }).sort({ n: 1 }).toArray()).map((d) => [d.n, d.t, d.k, d.tags])).toEqual([
      ['1', 'AB', '1', ['y']], ['12', 'CD', '12', ['y']], ['13', '?', '13', ['y']],
    ]);
    expect(await apply(undefined, '{"n": "12"}')).toBe(1);
    expect(await rows.countDocuments()).toBe(2);
    await expect(adapter.documents!.affected(lot, {}, { op: 'unset', field: '_id' }, user)).rejects.toMatchObject({ code: 'invalid_column' });
    await expect(adapter.documents!.affected(lot, { filter: '{"$where": "true"}' }, undefined, user)).rejects.toMatchObject({ code: 'forbidden_statement' });
  });

  it('lit en flux sans perte et importe avec un rapport', async () => {
    const texts: string[] = [];
    for await (const text of adapter.documents!.stream(ref, { filter: '', sort: [] }, { admin: false, write: false })) texts.push(text);
    expect(texts).toHaveLength(1);
    expect(texts[0]).toBe(stringify(parse(texts[0]!), 0));
    const target = { database: DB, name: 'charge' };
    const rows = ['{"_id": 1}', '{"_id": 1}', 'pas du json', '{"_id": 2}'].map((document) => ({ document }));
    expect(await adapter.documents!.load(target, rows, { stopOnError: false })).toMatchObject({ inserted: 2, failed: 2, errors: [{ line: 3 }, { line: 2 }] });
    await client.db(DB).collection('charge').deleteMany({});
    expect(await adapter.documents!.load(target, rows, { stopOnError: true })).toMatchObject({ inserted: 1, failed: 1, errors: [{ line: 2 }] });
    await adapter.documents!.load(target, [{ quand: '2026-01-02T03:04:05Z', jour: '2026-01-02' }], { stopOnError: true });
    const dated = await client.db(DB).collection('charge').findOne({ quand: { $type: 'date' } });
    expect(dated!.jour).toBe('2026-01-02');
  });

  it('explique une requête et propose un index', async () => {
    const target = { database: DB, name: 'plan' };
    await client.db(DB).collection('plan').insertMany(Array.from({ length: 50 }, (_, i) => ({ a: i % 5, b: i, c: i })));
    const query = { filter: '{"a": 1, "c": {"$gt": 10}}', sort: [{ field: 'b', dir: 'desc' as const }] };
    const before = await adapter.documents!.explain(target, query, { admin: false, write: false });
    expect(before).toMatchObject({ collectionScan: true, sortInMemory: true, suggestion: [['a', 1], ['b', -1], ['c', 1]] });
    await client.db(DB).collection('plan').createIndex({ a: 1, b: -1, c: 1 });
    const after = await adapter.documents!.explain(target, query, { admin: false, write: false });
    expect(after).toMatchObject({ collectionScan: false, sortInMemory: false, suggestion: null });
  });

  it('crée des collections avancées, compacte, analyse le schéma et valide', async () => {
    const make = async (name: string, options: CollectionOptions) => (await adapter.planAdmin(DB, { kind: 'createTable', name, columns: [], options }, { admin: false, write: true })).execute();
    await make('plafond', { capped: { size: 4096, max: 10 } });
    await make('releves', { timeseries: { timeField: 'quand', metaField: 'source', granularity: 'hours', expireAfterSeconds: 3600 } });
    await make('docs', {});
    await make('seau', { gridfs: true });
    await make('regle', { validator: '{"$jsonSchema": {"required": ["n"]}}' });
    const list = (await adapter.documents!.collections(DB)).collections;
    expect(list.find((c) => c.name === 'plafond')).toMatchObject({ capped: true });
    expect(list.find((c) => c.name === 'releves')).toMatchObject({ type: 'timeseries' });
    expect(list.map((c) => c.name)).toEqual(expect.arrayContaining(['seau.files', 'seau.chunks']));
    await expect(client.db(DB).collection('regle').insertOne({})).rejects.toThrow();

    const regle = { database: DB, name: 'regle' };
    await run({ kind: 'setValidation', name: 'regle', validator: '{}', level: 'off', action: 'warn' });
    await client.db(DB).collection('regle').insertMany([{ n: 1, t: ['a', 'b'] }, { n: 'x', t: ['a'] }, {}]);
    expect((await adapter.documents!.schema(regle)).fields.find((f) => f.path === 'n')).toEqual({ path: 'n', present: 2, types: expect.arrayContaining([['int', 1], ['string', 1]]) });
    expect(await adapter.documents!.values(regle, 't')).toEqual([{ value: '"a"', count: 2 }, { value: '"b"', count: 1 }]);
    await expect(run({ kind: 'setValidation', name: 'regle', validator: '{"$where": "1"}', level: 'strict', action: 'error' })).rejects.toMatchObject({ code: 'forbidden_statement' });
    expect((await adapter.documents!.info(regle)).options).toContain('"off"');
    // Un jeu de répliques refuse de compacter son primaire sans le forcer.
    if (!config.port || config.port === 57017) expect((await adapter.documents!.compact(regle)).freed).toBeGreaterThanOrEqual(0);
  });

  it('gère les fichiers GridFS et leurs morceaux', async () => {
    const seau = { database: DB, name: 'fichiers' };
    const chunks = client.db(DB).collection('fichiers.chunks');
    const content = Buffer.alloc(600_000, 7);
    await adapter.documents!.upload(seau, 'a.bin', Readable.from([content]));
    await adapter.documents!.upload(seau, 'Note.txt', Readable.from([Buffer.from('bonjour')]));
    const list = await adapter.documents!.files(seau, { search: 'note', sort: 'filename', dir: 'asc', offset: 0, limit: 10 });
    expect(list).toMatchObject({ total: 1, files: [{ filename: 'Note.txt', length: 7 }] });
    const all = (await adapter.documents!.files(seau, { search: '', sort: 'length', dir: 'desc', offset: 0, limit: 10 })).files;
    const download = await adapter.documents!.download(seau, all[0]!.key);
    const parts: Buffer[] = [];
    for await (const part of download.stream) parts.push(part as Buffer);
    expect(Buffer.concat(parts).equals(content)).toBe(true);
    await adapter.documents!.updateFile(seau, all[1]!.key, { filename: 'b.txt', metadata: '{"auteur": "ana", "n": {"$numberLong": "5"}}' });
    expect((await adapter.documents!.files(seau, { search: 'b.txt', sort: 'filename', dir: 'asc', offset: 0, limit: 10 })).files[0]!.metadata).toContain('$numberLong');

    // Depuis l'onglet Documents de `X.files`, les morceaux partent aussi.
    await adapter.remove({ database: DB, name: 'fichiers.files' }, all[0]!.key);
    expect(await chunks.countDocuments()).toBe(1);

    await chunks.insertMany([
      { _id: ObjectId.createFromTime(Date.now() / 1000 - 7200), files_id: 'perdu', n: 0 },
      { _id: new ObjectId(), files_id: 'en cours', n: 0 },
    ]);
    expect(await adapter.documents!.orphans(seau, false)).toEqual({ count: 1 });
    expect(await adapter.documents!.orphans(seau, true)).toEqual({ count: 1 });
    expect(await chunks.countDocuments()).toBe(2);
    expect(await adapter.documents!.removeFiles(seau, [all[1]!.key])).toBe(1);
    expect(await chunks.countDocuments()).toBe(1);
  });

  describe('corbeille', () => {
    const notes = { database: DB, name: 'notes' };
    const stored = () => client.db(DB).collection<{ _id: number }>('notes');
    const bin = () => client.db(DB).collection('_trash_notes');
    const page = () => adapter.documents!.trash(notes, { offset: 0, limit: 50 });
    const key = (id: number) => ({ _id: `{"v":{"$numberInt":"${id}"}}` });
    const user = { admin: false, write: true };

    beforeAll(async () => {
      await stored().insertMany([1, 2, 3, 4, 5, 6].map((n) => ({ _id: new Int32(n) as unknown as number, big: Long.fromString('9007199254740993'), real: new Double(5) })));
    });

    it('ne garde rien tant qu’elle n’est pas activée', async () => {
      expect(await page()).toEqual({ eligible: true, days: null, total: 0, entries: [] });
      await adapter.remove(notes, key(6));
      expect((await page()).total).toBe(0);
    });

    it('reçoit les trois sortes de suppression, types intacts', async () => {
      await adapter.documents!.configureTrash(notes, 0);
      await adapter.remove(notes, key(1));
      expect(await adapter.documents!.removeMany(notes, [key(2), key(3)])).toBe(2);
      const done = await adapter.documents!.batch(notes, { filter: '{"_id": {"$gte": 4}}' }, undefined, user, { signal: new AbortController().signal, progress: () => {} });
      expect(done).toBe(2);
      expect(await stored().countDocuments()).toBe(0);

      const { days, total, entries } = await page();
      expect([days, total]).toEqual([0, 5]);
      expect(entries.every((e) => e.document.includes('"9007199254740993"') && e.document.includes('"$numberDouble": "5.0"'))).toBe(true);
      await expect(adapter.remove(notes, key(1))).rejects.toMatchObject({ code: 'row_not_found' });
      expect((await page()).total).toBe(5);
    });

    it('restaure sans écraser un _id repris', async () => {
      await stored().insertOne({ _id: 1 });
      const entries = (await page()).entries.filter((e) => /"_id": [12],/.test(e.document));
      expect(await adapter.documents!.restoreTrash(notes, entries.map((e) => e.key))).toEqual({ restored: 1, skipped: 1 });
      expect(await stored().findOne({ _id: 1 })).toEqual({ _id: 1 });
      const back = await stored().findOne({ _id: 2 }, { promoteValues: false });
      expect([(back as unknown as { big: Long }).big.toString(), (back as unknown as { real: { _bsontype: string } }).real._bsontype]).toEqual(['9007199254740993', 'Double']);
      expect((await page()).total).toBe(4);
    });

    it('purge une entrée puis se vide', async () => {
      const [first] = (await page()).entries;
      expect(await adapter.documents!.purgeTrash(notes, [first!.key])).toBe(1);
      expect(await adapter.documents!.purgeTrash(notes)).toBe(3);
      expect((await page()).total).toBe(0);
    });

    it('règle la rétention par un index TTL', async () => {
      const ttl = async () => (await bin().indexes()).find((i) => i.name === 'trash_retention')?.expireAfterSeconds;
      await adapter.documents!.configureTrash(notes, 7);
      expect(await ttl()).toBe(7 * 86_400);
      await adapter.documents!.configureTrash(notes, 30);
      expect(await ttl()).toBe(30 * 86_400);
      await adapter.documents!.configureTrash(notes, 0);
      expect(await ttl()).toBeUndefined();
    });

    it('suit la collection renommée', async () => {
      await stored().insertOne({ _id: 9 });
      await adapter.remove(notes, key(9));
      await (await adapter.planAdmin(DB, { kind: 'renameTable', name: 'notes', to: 'carnet' })).execute();
      const moved = await adapter.documents!.trash({ database: DB, name: 'carnet' }, { offset: 0, limit: 10 });
      expect([moved.days, moved.total]).toEqual([0, 1]);
      expect((await page()).days).toBeNull();
    });

    it('n’est pas proposée aux vues, séries temporelles et GridFS', async () => {
      for (const name of ['v1', 'mesures', 'photos.files', 'config', '_trash_notes']) {
        expect((await adapter.documents!.trash({ database: DB, name }, { offset: 0, limit: 10 })).eligible).toBe(false);
        await expect(adapter.documents!.configureTrash({ database: DB, name }, 0)).rejects.toMatchObject({ code: 'unsupported_operation' });
      }
    });
  });

  describe.skipIf(!VERSION)('sauvegarde et restauration', () => {
    const SOURCE = 'ologic_dump';
    const COPY = 'ologic_copie';
    const dir = mkdtempSync(path.join(tmpdir(), 'ologicdb-dump-'));
    const archive = path.join(dir, 'archive');
    const dump = async (gzip: boolean) =>
      pipeline(await adapter.documents!.dump(SOURCE, { gzip, tools: TOOLS }), createWriteStream(archive));
    const restore = (database: string, replace = false) => adapter.documents!.restore(database, archive, { replace, tools: TOOLS });

    beforeAll(async () => {
      await Promise.all([SOURCE, COPY].map((name) => client.db(name).dropDatabase()));
      const db = client.db(SOURCE);
      await db.collection<ReturnType<typeof typed>>('types').insertOne(typed());
      await db.collection('types').createIndex({ date: 1 }, { name: 'par_date', expireAfterSeconds: 3_000_000_000 % 2 ** 31 });
      await db.command({ create: 'vue', viewOn: 'types', pipeline: [{ $project: { big: 1 } }] });
      await db.createCollection('releves', { timeseries: { timeField: 't', metaField: 'm' } });
      await db.collection('releves').insertMany([1, 2, 3].map((n) => ({ t: new Date(Date.UTC(2026, 0, n)), m: 'a', n })));
    });
    afterAll(async () => {
      rmSync(dir, { recursive: true, force: true });
      await Promise.all([SOURCE, COPY].map((name) => client.db(name).dropDatabase()));
    });

    it.each([false, true])('restaure vers une autre base, gzip : %s', async (gzip) => {
      await client.db(COPY).dropDatabase();
      await dump(gzip);
      expect(await restore(COPY)).toEqual({ collections: 3, restored: expect.any(Number), failed: 0 });
      const db = client.db(COPY);
      const read = async (name: string) => stringify(await db.collection(name).findOne({}, { promoteValues: false }));
      expect(await read('types')).toBe(stringify(typed()));
      expect((await db.collection('types').indexes()).map((i) => i.name)).toContain('par_date');
      expect(await db.collection('vue').findOne()).toHaveProperty('big');
      const list = await db.listCollections().toArray();
      expect(list.find((c) => c.name === 'releves')!.type).toBe('timeseries');
      expect(await db.collection('releves').countDocuments()).toBe(3);
      // La source n'a pas bougé.
      expect(await client.db(SOURCE).collection('releves').countDocuments()).toBe(3);
    });

    it('refuse d’écraser sans remplacement explicite', async () => {
      await client.db(COPY).collection('types').deleteMany({});
      await client.db(COPY).collection('autre').insertOne({});
      await expect(restore(COPY)).rejects.toMatchObject({ code: 'restore_conflict', detail: 'releves, types, vue' });
      expect(await client.db(COPY).collection('types').countDocuments()).toBe(0);
      expect((await restore(COPY, true)).failed).toBe(0);
      expect(await client.db(COPY).collection('types').countDocuments()).toBe(1);
      expect(await client.db(COPY).collection('releves').countDocuments()).toBe(3);
      // Ce que l'archive ne contient pas reste.
      expect(await client.db(COPY).collection('autre').countDocuments()).toBe(1);
    });

    it('refuse un fichier qui n’est pas une archive', async () => {
      writeFileSync(archive, 'pas une archive');
      await expect(restore(COPY)).rejects.toMatchObject({ code: 'invalid_archive' });
    });

    it('donne une erreur, sans secret, quand l’outil échoue', async () => {
      const broken = createAdapter({ ...config, username: 'inconnu', password: 'secret-à-taire' });
      const failure = await broken.documents!.dump(SOURCE, { gzip: false, tools: TOOLS }).catch((err: { code: string; detail: string }) => err);
      expect(failure).toMatchObject({ code: 'tool_failed' });
      expect((failure as { detail: string }).detail).not.toContain('secret');
    });
  });

  it('importe un grand entier de CSV en Long', async () => {
    await adapter.importRows({ database: DB, name: 'csv' }, [{ n: '9007199254740993' }]);
    const stored = await client.db(DB).collection('csv').findOne({}, { promoteValues: false });
    expect((stored!.n as Long).toString()).toBe('9007199254740993');
  });
});

describe.runIf(IT)('compte limité à une collection', () => {
  const root = new MongoClient(`mongodb://root:${PASSWORD}@127.0.0.1:57017/?authSource=admin&directConnection=true`);
  beforeAll(async () => {
    const admin = root.db('admin');
    await root.db(DB).collection('visible').insertOne({});
    await root.db(DB).collection('cachee').insertOne({});
    await admin.command({ dropUser: 'limite' }).catch(() => {});
    await admin.command({ dropRole: 'uneCollection' }).catch(() => {});
    await admin.command({ createRole: 'uneCollection', privileges: [{ resource: { db: DB, collection: 'visible' }, actions: ['find'] }], roles: [] });
    await admin.command({ createUser: 'limite', pwd: PASSWORD, roles: ['uneCollection'] });
  });
  afterAll(async () => {
    await root.db('admin').command({ dropUser: 'limite' });
    await root.db('admin').command({ dropRole: 'uneCollection' });
    await root.db(DB).dropDatabase();
    await root.close();
    await closeMongoClients();
  });

  it('retombe sur la liste des noms autorisés', async () => {
    const adapter = createAdapter({ ...base, port: 57017, username: 'limite', password: PASSWORD });
    expect(await adapter.documents!.collections(DB)).toEqual({ collections: [{ name: 'visible', type: 'collection' }], restricted: true });
  });
});
