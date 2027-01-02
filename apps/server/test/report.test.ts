import { describe, expect, it } from 'vitest';
import type { ReportSpec } from '@ologicdb/shared';
import { add, divide, formatDecimal, parseDecimal } from '../src/report/decimal';
import { bucketKey, buildReport, isNumericType, join, type LoadedSource } from '../src/report/engine';

const clients: LoadedSource = {
  columns: ['id', 'nom', 'ville'],
  types: ['integer', 'text', 'text'],
  rows: [[1, 'Ana', 'Laval'], [2, 'Bo', 'Québec'], [3, 'Cy', null]],
};
const orders: LoadedSource = {
  columns: ['client', 'total', 'date'],
  types: ['decimal(10,0)', 'numeric', 'date'],
  rows: [['1', '0.10', '2026-01-15'], ['1.00', '0.20', '2026-04-02'], ['2', '5', '2026-01-01 10:00:00'], [null, '9', '2026-02-02']],
};
const column = (source: number, name: string) => ({ source, column: name, label: name, format: 'auto' as const });

const spec = (patch: Partial<ReportSpec> = {}): ReportSpec => ({
  sources: [
    { connectionId: 'a', db: 'x', name: 'clients' },
    { connectionId: 'b', db: 'y', name: 'orders' },
  ],
  joins: [{ type: 'left', on: [{ left: { source: 0, column: 'id' }, right: 'client' }] }],
  columns: [column(0, 'nom'), column(1, 'total')],
  filters: [],
  groups: [],
  measures: [],
  sort: [],
  summaryOnly: false,
  title: '', subtitle: '', footer: '', paper: 'letter', landscape: false, currency: 'CAD',
  ...patch,
});

describe('décimaux', () => {
  it('additionne sans erreur de flottant', () => {
    expect(formatDecimal(add(parseDecimal('0.10')!, parseDecimal(0.2)!))).toBe('0.3');
    expect(formatDecimal(parseDecimal('-12345678901234567890.5')!)).toBe('-12345678901234567890.5');
    expect(formatDecimal(parseDecimal('1.5e3')!)).toBe('1500');
    expect(formatDecimal(parseDecimal('2e-3')!)).toBe('0.002');
    expect(parseDecimal('abc')).toBeNull();
    expect(parseDecimal('NaN')).toBeNull();
    expect(parseDecimal(true)).toBeNull();
  });
  it('arrondit la moyenne au plus proche', () => {
    expect(formatDecimal(divide(parseDecimal('2')!, 3))).toBe('0.6667');
    expect(formatDecimal(divide(parseDecimal('-2')!, 3))).toBe('-0.6667');
  });
});

describe('jointure', () => {
  it('reconnaît les types numériques', () => {
    for (const type of ['int', 'int4', 'bigint', 'decimal(10,2)', 'NUMBER', 'Double | Int32', 'money']) expect(isNumericType(type), type).toBe(true);
    for (const type of ['text', 'interval', 'point', 'varchar(10)', 'objectId']) expect(isNumericType(type), type).toBe(false);
  });
  it('compare les nombres par valeur, garde les lignes sans correspondance à gauche et ignore les NULL', () => {
    expect(join([clients, orders], spec())).toHaveLength(4);
    expect(join([clients, orders], spec({ joins: [{ type: 'inner', on: spec().joins[0]!.on }] }))).toHaveLength(3);
  });
  it('compare le texte exactement, et les UUID sans égard à la casse', () => {
    const left: LoadedSource = { columns: ['k'], types: ['text'], rows: [['007'], ['AAAAAAAA-0000-0000-0000-000000000000']] };
    const right: LoadedSource = { columns: ['k'], types: ['text'], rows: [['7'], ['aaaaaaaa-0000-0000-0000-000000000000']] };
    expect(join([left, right], { joins: [{ type: 'inner', on: [{ left: { source: 0, column: 'k' }, right: 'k' }] }], filters: [] })).toHaveLength(1);
  });
  it('rend le lien interne quand la source jointe est filtrée, sauf pour « est vide »', () => {
    // La source arrive déjà filtrée par son moteur.
    const filtered = { ...orders, rows: [orders.rows[2]!] };
    expect(join([clients, filtered], spec({ filters: [{ source: 1, column: 'total', op: 'gt', value: '1' }] }))).toHaveLength(1);
    const orphans = join([clients, orders], spec({ filters: [{ source: 1, column: 'total', op: 'isNull' }] }));
    expect(orphans.map((r) => r[0]![1])).toEqual(['Cy']);
  });
  it('refuse une jointure trop grande au lieu de la couper', () => {
    expect(() => join([clients, orders], spec(), 2)).toThrowError('report_join_too_large');
  });
});

describe('rapport', () => {
  const measures = [
    { ...column(1, 'total'), fn: 'sum' as const },
    { ...column(0, '*'), fn: 'count' as const },
    { ...column(1, 'total'), fn: 'count' as const },
    { ...column(0, 'nom'), fn: 'countDistinct' as const },
    { ...column(1, 'total'), fn: 'avg' as const },
    { ...column(1, 'total'), fn: 'min' as const },
    { ...column(1, 'total'), fn: 'max' as const },
  ];

  it('calcule les totaux et les sous-totaux, vides en dernier', () => {
    const root = buildReport([clients, orders], spec({ measures, groups: [{ ...column(0, 'ville'), dir: 'desc' }] }));
    expect(root.values).toEqual(['5.3', 4, 3, 3, '1.766667', '0.10', '5']);
    expect(root.groups.map((g) => g.key)).toEqual(['Québec', 'Laval', null]);
    expect(root.groups[1]!.values).toEqual(['0.3', 2, 2, 1, '0.15', '0.10', '0.20']);
    expect(root.groups[2]!.values).toEqual([null, 1, 0, 1, null, null, null]);
    expect(root.groups[1]!.rows).toEqual([['Ana', '0.10'], ['Ana', '0.20']]);
  });
  it('regroupe les dates par période', () => {
    const root = buildReport([clients, orders], spec({ groups: [{ ...column(1, 'date'), bucket: 'quarter', dir: 'asc' }], summaryOnly: true }));
    expect(root.groups.map((g) => [g.key, g.count])).toEqual([['2026-Q1', 2], ['2026-Q2', 1], [null, 1]]);
    expect(root.groups[0]!.rows).toEqual([]);
    expect(bucketKey('2026-04-02T00:00:00Z', 'month', 'd')).toBe('2026-04');
    expect(() => bucketKey(12, 'year', 'd')).toThrowError('report_not_date');
  });
  it('trie le détail, les vides en dernier dans les deux sens', () => {
    const rows = (dir: 'asc' | 'desc') => buildReport([clients, orders], spec({ sort: [{ column: 1, dir }] })).rows.map((r) => r[1]);
    expect(rows('asc')).toEqual(['0.10', '0.20', '5', null]);
    expect(rows('desc')).toEqual(['5', '0.20', '0.10', null]);
  });
  it('refuse une somme de texte et un détail trop long', () => {
    expect(() => buildReport([clients, orders], spec({ measures: [{ ...column(0, 'nom'), fn: 'sum' }] }))).toThrowError('report_not_numeric');
    expect(() => buildReport([clients, orders], spec(), 2)).toThrowError('report_detail_too_large');
    expect(() => buildReport([clients, orders], spec({ summaryOnly: true, groups: [{ ...column(0, 'id'), dir: 'asc' }] }), 2)).toThrowError('report_groups_too_large');
  });
});
