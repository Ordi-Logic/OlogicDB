import { describe, expect, it } from 'vitest';
import { ancestorsOf, filterTree, groupCollections, isSystemCollection, sortCollections, type MongoCollection, type TreeItem } from '../src/model';

const col = (name: string): MongoCollection => ({ name, type: 'collection' });
const view = (name: string, viewOn: string): MongoCollection => ({ name, type: 'view', options: { viewOn } });
const shape = (items: TreeItem[]): unknown[] =>
  items.map((i) => (i.kind === 'bucket' ? { bucket: i.name } : i.views.length ? [i.name, shape(i.views)] : i.name));
const tree = (...cols: MongoCollection[]) => groupCollections(cols);

describe('groupCollections', () => {
  it('fusionne X.files et X.chunks en un bucket', () => {
    expect(shape(tree(col('a'), col('fs.chunks'), col('fs.files'), col('z')))).toEqual(['a', { bucket: 'fs' }, 'z']);
  });
  it('laisse un X.files seul en collection', () => {
    expect(shape(tree(col('x.files')))).toEqual(['x.files']);
  });
  it('range les vues sous leur source, même sur une vue', () => {
    expect(shape(tree(col('a'), view('v1', 'a'), view('v2', 'v1'), col('b')))).toEqual([['a', [['v1', ['v2']]]], 'b']);
  });
  it('laisse à la racine les vues orphelines ou cycliques', () => {
    expect(shape(tree(view('x', 'absente'), view('p', 'q'), view('q', 'p')))).toEqual(['x', 'p', 'q']);
  });
  it('ne perd aucune vue posée sur un cycle ou sur elle-même', () => {
    expect(shape(tree(view('p', 'q'), view('q', 'p'), view('r', 'p'), view('s', 's')))).toEqual(['p', 'q', 'r', 's']);
  });
});

describe('tri, filtre et dépliage', () => {
  it('trie sans casse ni accents, en ordre naturel', () => {
    expect(sortCollections(['item10', 'Zoo', 'éléphant', 'item2', 'abeille'].map(col)).map((c) => c.name)).toEqual([
      'abeille', 'éléphant', 'item2', 'item10', 'Zoo',
    ]);
  });
  const items = tree(col('clients'), view('actifs', 'clients'), view('actifs_qc', 'actifs'), view('resume', 'clients'), col('commandes'), col('photos.chunks'), col('photos.files'));
  it('garde les éléments trouvés et les parents des vues trouvées', () => {
    expect(shape(filterTree(items, 'QC'))).toEqual([['clients', [['actifs', ['actifs_qc']]]]]);
    expect(shape(filterTree(items, 'com'))).toEqual(['commandes']);
    expect(shape(filterTree(items, 'files'))).toEqual([{ bucket: 'photos' }]);
    expect(filterTree(items, 'zzz')).toEqual([]);
  });
  it('donne les parents à déplier', () => {
    expect(ancestorsOf(items, 'actifs_qc')).toEqual(['clients', 'actifs']);
    expect(ancestorsOf(items, 'commandes')).toEqual([]);
    expect(ancestorsOf(items, 'photos.files')).toEqual(['photos']);
    expect(ancestorsOf(items, 'absente')).toBeNull();
  });
  it('reconnaît les collections système', () => {
    expect(['system.views', 'system.buckets.x', '_trash_config', '_trash_clients'].every(isSystemCollection)).toBe(true);
    expect(['clients', 'systeme', '_id'].some(isSystemCollection)).toBe(false);
  });
});
