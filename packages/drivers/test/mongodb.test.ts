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
