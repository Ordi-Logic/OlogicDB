import { describe, expect, it } from 'vitest';
import { fromFilter, toFilter, typedValue, unsafeInteger, type MongoField, type VisualFilter } from '../src/model';

const fields: MongoField[] = [
  { path: '_id', types: ['ObjectId'] },
  { path: 'code', types: ['string'] },
  { path: 'big', types: ['Long'] },
  { path: 'prix', types: ['Decimal128'] },
  { path: 'cree', types: ['date'] },
  { path: 'mixte', types: ['number', 'string'] },
];

describe('filtre visuel', () => {
  it('convertit la valeur selon le type détecté du champ', () => {
    expect(typedValue('65a000000000000000000001', ['ObjectId'])).toEqual({ $oid: '65a000000000000000000001' });
    expect(typedValue('42', ['string'])).toBe('42');
    expect(typedValue('42', ['number'])).toBe(42);
    expect(typedValue('42', ['number', 'string'])).toBe(42);
    expect(typedValue('9007199254740993')).toEqual({ $numberLong: '9007199254740993' });
    expect(typedValue('1.50', ['Decimal128'])).toEqual({ $numberDecimal: '1.50' });
    expect(typedValue('2026-01-02', ['date', 'null'])).toEqual({ $date: '2026-01-02T00:00:00.000Z' });
    expect(typedValue('"42"')).toBe('42');
  });

  it('produit chaque opérateur', () => {
    const one = (field: string, op: VisualFilter['rows'][number]['op'], value = '') => toFilter({ combinator: 'and', rows: [{ field, op, value }] }, fields);
    expect(one('code', 'eq', '7')).toEqual({ code: '7' });
    expect(one('n', 'neq', '7')).toEqual({ n: { $ne: 7 } });
    expect(one('n', 'gte', '7')).toEqual({ n: { $gte: 7 } });
    expect(one('code', 'startsWith', 'a.b')).toEqual({ code: { $regex: '^a\\.b', $options: 'i' } });
    expect(one('code', 'in', 'a, b')).toEqual({ code: { $in: ['a', 'b'] } });
    expect(one('code', 'notExists')).toEqual({ code: { $exists: false } });
    expect(one('code', 'isNull')).toEqual({ code: { $type: 'null' } });
  });

  it('ne laisse pas une valeur saisie devenir un opérateur', () => {
    expect(toFilter({ combinator: 'and', rows: [{ field: 'n', op: 'eq', value: '{"$gt": 0}' }] })).toEqual({ n: { $eq: { $gt: 0 } } });
    expect(toFilter({ combinator: 'and', rows: [{ field: '$where', op: 'eq', value: '1' }] })).toEqual({});
  });

  it.each([
    '{"n":{"$gt":1,"$lte":5}}',
    '{"$or":[{"code":"42"},{"_id":{"$oid":"65a000000000000000000001"}}]}',
    '{"$and":[{"code":{"$regex":"^a\\\\.b","$options":"i"}},{"big":{"$in":[{"$numberLong":"5"},{"$numberLong":"6"}]}}]}',
    '{"code":{"$exists":true},"x":{"$type":"null"}}',
    '{"sub":{"a":1}}',
  ])('fait l’aller-retour de %s sans perte', (json) => {
    const visual = fromFilter(json)!;
    const back = toFilter(visual, fields);
    // Plusieurs conditions implicites deviennent un $and équivalent.
    expect(fromFilter(JSON.stringify(back))).toEqual(visual);
    if (json.startsWith('{"$')) expect(back).toEqual(JSON.parse(json));
  });

  it.each([
    '{"$nor":[{"a":1}]}',
    '{"a":{"$elemMatch":{"b":1}}}',
    '{"a":{"$regex":"a|b","$options":"i"}}',
    '{"a":{"$regex":"ab"}}',
    '{"$or":[{"a":1,"b":2}]}',
    '{"n":9007199254740993}',
    'pas du JSON',
  ])('laisse en JSON le filtre trop complexe %s', (json) => {
    expect(fromFilter(json)).toBeNull();
  });

  it('repère les entiers qui seraient arrondis', () => {
    expect(unsafeInteger('{"a": 9007199254740993}')).toBe('9007199254740993');
    expect(unsafeInteger('{"a": "9007199254740993", "b": 1.5}')).toBeUndefined();
  });
});
