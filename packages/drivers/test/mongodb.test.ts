import { Binary, Decimal128, Double, Int32, Long, MongoClient, ObjectId } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { groupCollections, sortCollections } from '@ologicdb/shared/model';
import { closeMongoClients, createAdapter, type ConnectionConfig } from '../src';
import { parse, stringify } from '../src/mongodb/ejson';

const IT = !!process.env.OLOGICDB_IT;
const PASSWORD = 'Test_pass_123';
const base = { engine: 'mongodb' as const, host: '127.0.0.1', username: '', password: '', database: '', file: '', tls: false, tlsVerify: true, srv: false };
const DB = 'ologic_module';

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
  const user = { admin: false };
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
    expect((await adapter.documents!.find(items, { filter: '{"$where": "true"}', sort: [], limit: 20, offset: 0 }, { admin: true })).documents).toHaveLength(10);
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
