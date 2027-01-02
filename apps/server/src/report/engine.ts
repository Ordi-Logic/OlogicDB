import type { RawValue } from '@ologicdb/drivers';
import {
  REPORT_MAX_DETAIL_ROWS, REPORT_MAX_JOINED_ROWS,
  type DateBucket, type ReportMeasure, type ReportNode, type ReportRef, type ReportSpec, type Scalar,
} from '@ologicdb/shared';
import { HttpError } from '../errors';
import { add, compare, divide, formatDecimal, parseDecimal, type Decimal } from './decimal';

/** Une source lue : les colonnes demandées et leurs types selon le catalogue. */
export interface LoadedSource {
  columns: string[];
  types: string[];
  rows: RawValue[][];
}
/** Une ligne jointe : la ligne de chaque source, absente si la jointure gauche n'a rien trouvé. */
type Row = (RawValue[] | undefined)[];
type Read = (row: Row) => RawValue;

const NUMERIC = /^((tiny|small|medium|big)?int(eger|\d)?\b|(small|big)?serial|decimal|numeric|number\b|float|double|real|(small)?money|binary_(float|double))|\b(Int32|Long|Double|Decimal128)\b/i;
export const isNumericType = (type: string) => NUMERIC.test(type);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function keyPart(value: RawValue, numeric: boolean): string {
  if (Buffer.isBuffer(value)) return value.toString('hex');
  if (numeric) {
    const decimal = parseDecimal(typeof value === 'boolean' ? Number(value) : value);
    if (decimal) return formatDecimal(decimal);
  }
  const text = String(value);
  return UUID.test(text) ? text.toLowerCase() : text;
}

function reader(sources: LoadedSource[], { source, column }: ReportRef): { read: Read; type: string } {
  const index = sources[source]!.columns.indexOf(column);
  if (index < 0) throw new HttpError(400, 'invalid_column', column);
  return { read: (row) => row[source]?.[index] ?? null, type: sources[source]!.types[index] ?? '' };
}

/** Jointures par hachage, dans l'ordre des sources. `NULL` ne correspond jamais. */
export function join(sources: LoadedSource[], spec: Pick<ReportSpec, 'joins' | 'filters'>, max = REPORT_MAX_JOINED_ROWS): Row[] {
  let rows: Row[] = sources[0]!.rows.map((r) => [r]);
  spec.joins.forEach((step, i) => {
    const index = i + 1;
    // Un filtre sur la source jointe ne garde que les lignes qui ont une correspondance.
    const inner = step.type === 'inner' || spec.filters.some((f) => f.source === index && f.op !== 'isNull');
    const pairs = step.on.map(({ left, right }) => {
      const a = reader(sources, left);
      const b = reader(sources, { source: index, column: right });
      return { left: a.read, right: b.read, numeric: isNumericType(a.type) || isNumericType(b.type) };
    });
    const keyOf = (row: Row, side: 'left' | 'right') => {
      const parts: string[] = [];
      for (const pair of pairs) {
        const value = pair[side](row);
        if (value === null) return null;
        parts.push(keyPart(value, pair.numeric));
      }
      return JSON.stringify(parts);
    };
    const lookup = new Map<string, RawValue[][]>();
    const probe: Row = [];
    for (const right of sources[index]!.rows) {
      probe[index] = right;
      const key = keyOf(probe, 'right');
      if (key === null) continue;
      const list = lookup.get(key);
      if (list) list.push(right);
      else lookup.set(key, [right]);
    }
    const joined: Row[] = [];
    for (const row of rows) {
      const key = keyOf(row, 'left');
      const matches = key === null ? undefined : lookup.get(key);
      for (const match of matches ?? (inner ? [] : [undefined])) {
        if (joined.length >= max) throw new HttpError(422, 'report_join_too_large');
        const next = row.slice();
        next[index] = match;
        joined.push(next);
      }
    }
    rows = joined;
  });
  // « est vide » sur une source jointe vaut aussi pour les lignes sans correspondance.
  const empties = spec.filters.filter((f) => f.source > 0 && f.op === 'isNull').map((f) => reader(sources, f).read);
  return empties.length ? rows.filter((row) => empties.every((read) => read(row) === null)) : rows;
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})/;

export function bucketKey(value: RawValue, bucket: DateBucket, column: string): string | null {
  if (value === null) return null;
  const match = DATE.exec(String(value));
  if (!match) throw new HttpError(422, 'report_not_date', column);
  const [day, year, month] = match;
  if (bucket === 'day') return day;
  if (bucket === 'month') return `${year}-${month}`;
  if (bucket === 'quarter') return `${year}-Q${Math.ceil(Number(month) / 3)}`;
  return year!;
}

const display = (value: RawValue): Scalar => (Buffer.isBuffer(value) ? value.toString('hex') : value);

/** Nombres par valeur, le reste comme texte ; les vides en dernier. */
function order(a: RawValue, b: RawValue, numeric: boolean): number {
  if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
  if (numeric) {
    const x = parseDecimal(a);
    const y = parseDecimal(b);
    if (x && y) return compare(x, y);
  }
  return String(display(a)).localeCompare(String(display(b)), undefined, { numeric: true });
}

function aggregate(rows: Row[], measure: ReportMeasure, read: Read | null, numeric: boolean): Scalar {
  if (!read) return rows.length;
  const values: Exclude<RawValue, null>[] = [];
  for (const row of rows) {
    const value = read(row);
    if (value !== null) values.push(value);
  }
  if (measure.fn === 'count') return values.length;
  if (measure.fn === 'countDistinct') return new Set(values.map((v) => keyPart(v, numeric))).size;
  if (!values.length) return null;
  if (measure.fn === 'min' || measure.fn === 'max') {
    const sign = measure.fn === 'min' ? -1 : 1;
    let best = values[0]!;
    for (const value of values) if (order(value, best, numeric) * sign > 0) best = value;
    return display(best);
  }
  let sum: Decimal = { units: 0n, scale: 0 };
  for (const value of values) {
    const decimal = parseDecimal(value);
    if (!decimal) throw new HttpError(422, 'report_not_numeric', measure.column);
    sum = add(sum, decimal);
  }
  return formatDecimal(measure.fn === 'sum' ? sum : divide(sum, values.length));
}

/** Groupes, sous-totaux, totaux et lignes de détail. */
export function buildReport(sources: LoadedSource[], spec: ReportSpec, maxDetail = REPORT_MAX_DETAIL_ROWS): ReportNode {
  const rows = join(sources, spec);
  if (!spec.summaryOnly && rows.length > maxDetail) throw new HttpError(422, 'report_detail_too_large');

  const columns = spec.columns.map((c) => reader(sources, c));
  const measures = spec.measures.map((m) => {
    const found = m.column === '*' ? null : reader(sources, m);
    return { measure: m, read: found?.read ?? null, numeric: !!found && isNumericType(found.type) };
  });
  const groups = spec.groups.map((g) => {
    const { read, type } = reader(sources, g);
    return {
      dir: g.dir === 'asc' ? 1 : -1,
      // Une période se trie comme du texte, une valeur selon son type.
      numeric: !g.bucket && isNumericType(type),
      key: g.bucket ? (row: Row) => bucketKey(read(row), g.bucket!, g.column) : read,
    };
  });

  const sortRows = (list: Row[]) =>
    spec.sort.length
      ? list.toSorted((a, b) => {
          for (const s of spec.sort) {
            const { read, type } = columns[s.column]!;
            const x = read(a);
            const y = read(b);
            const result = order(x, y, isNumericType(type));
            // Les vides restent en dernier dans les deux sens.
            if (result) return s.dir === 'asc' || x === null || y === null ? result : -result;
          }
          return 0;
        })
      : list;

  let count = 0;
  function node(key: Scalar, list: Row[], level: number): ReportNode {
    const values = measures.map(({ measure, read, numeric }) => aggregate(list, measure, read, numeric));
    const group = groups[level];
    if (!group) {
      const detail = spec.summaryOnly ? [] : sortRows(list).map((row) => columns.map(({ read }) => read(row)));
      // Les binaires sont remplacés par leur taille à l'encodage.
      return { key, count: list.length, values, groups: [], rows: detail as ReportNode['rows'] };
    }
    const parts = new Map<string, { value: RawValue; rows: Row[] }>();
    for (const row of list) {
      const value = group.key(row);
      const id = value === null ? '' : JSON.stringify(keyPart(value, group.numeric));
      const part = parts.get(id);
      if (part) part.rows.push(row);
      else {
        if (++count > maxDetail) throw new HttpError(422, 'report_groups_too_large');
        parts.set(id, { value, rows: [row] });
      }
    }
    const sorted = [...parts.values()].sort((a, b) => {
      const result = order(a.value, b.value, group.numeric);
      return a.value === null || b.value === null ? result : result * group.dir;
    });
    return { key, count: list.length, values, groups: sorted.map((p) => node(display(p.value), p.rows, level + 1)), rows: [] };
  }
  return node(null, rows, 0);
}
