/** Filtre visuel MongoDB : lignes champ / opérateur / valeur ↔ Extended JSON, sans dépendance. */
import type { MongoField } from './mongo';

export const MONGO_OPS = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'startsWith', 'in', 'exists', 'notExists', 'isNull'] as const;
export type MongoOp = (typeof MONGO_OPS)[number];
export const VALUELESS_OPS: readonly MongoOp[] = ['exists', 'notExists', 'isNull'];
export interface FilterRow {
  field: string;
  op: MongoOp;
  value: string;
  /** Valeur telle que lue d'un filtre JSON : réutilisée tant qu'elle n'est pas retouchée. */
  json?: unknown;
}
export interface VisualFilter {
  combinator: 'and' | 'or';
  rows: FilterRow[];
}

const TOKEN = /"(?:[^"\\]|\\.)*"|-?\d+(\.\d+)?([eE][+-]?\d+)?/g;

/** Entier écrit sans enveloppe et trop grand pour être lu exactement. */
export function unsafeInteger(text: string): string | undefined {
  for (const [token, fraction, exponent] of text.matchAll(TOKEN)) {
    if (token[0] !== '"' && !fraction && !exponent && !Number.isSafeInteger(Number(token))) return token;
  }
  return undefined;
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

/** `{"$oid": …}`, `{"$date": …}`… : une valeur, pas un opérateur. */
const WRAPPERS = ['$oid', '$date', '$numberLong', '$numberDecimal', '$numberDouble', '$numberInt', '$binary', '$uuid', '$timestamp', '$regularExpression', '$minKey', '$maxKey'];
export const wrapperOf = (v: unknown): string | null => {
  if (!isObject(v)) return null;
  const keys = Object.keys(v);
  return keys.length === 1 && WRAPPERS.includes(keys[0]!) ? keys[0]! : null;
};

const INTEGER = /^-?\d+$/;
const NUMBER = /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/;

/** Convertit le texte saisi selon le type détecté du champ. */
export function typedValue(text: string, types: string[] = []): unknown {
  // Extended JSON saisi à la main : {"$oid": "…"}, "texte entre guillemets", [1, 2]…
  if (/^\s*[{["]/.test(text) && !unsafeInteger(text)) {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      // Pas du JSON : du texte.
    }
  }
  const only = types.filter((t) => t !== 'null' && t !== 'array');
  const type = only.length === 1 ? only[0] : undefined;
  if (type === 'string') return text;
  if (type === 'ObjectId') return /^[0-9a-f]{24}$/i.test(text) ? { $oid: text } : text;
  if (type === 'date') {
    const date = new Date(text);
    return Number.isNaN(date.getTime()) ? text : { $date: date.toISOString() };
  }
  if (type === 'Long' && INTEGER.test(text)) return { $numberLong: text };
  if (type === 'Decimal128' && NUMBER.test(text)) return { $numberDecimal: text };
  if (NUMBER.test(text)) {
    return INTEGER.test(text) && !Number.isSafeInteger(Number(text)) ? { $numberLong: text } : Number(text);
  }
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (text === 'null') return null;
  return text;
}

/** Forme affichée d'une valeur dans la zone de saisie. */
export function valueText(v: unknown): string {
  const wrapper = wrapperOf(v);
  const inner = wrapper ? (v as Json)[wrapper] : v;
  return typeof inner === 'string' ? inner : JSON.stringify(inner);
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const unescapeRegex = (s: string) => s.replace(/\\([.*+?^${}()|[\]\\])/g, '$1');
const COMPARISONS = { neq: '$ne', gt: '$gt', gte: '$gte', lt: '$lt', lte: '$lte' } as const;

function clause(row: FilterRow, types: string[]): Json {
  const value = () => (row.json !== undefined ? row.json : typedValue(row.value, types));
  const on = (condition: unknown) => ({ [row.field]: condition });
  switch (row.op) {
    case 'eq': {
      const v = value();
      // Un objet quelconque serait lu comme des opérateurs sans $eq.
      return on(isObject(v) && !wrapperOf(v) ? { $eq: v } : v);
    }
    case 'contains':
    case 'startsWith':
      return on({ $regex: (row.op === 'startsWith' ? '^' : '') + escapeRegex(row.value), $options: 'i' });
    case 'in':
      return on({ $in: row.json !== undefined ? row.json : row.value.split(',').map((v) => typedValue(v.trim(), types)) });
    case 'exists':
      return on({ $exists: true });
    case 'notExists':
      return on({ $exists: false });
    case 'isNull':
      return on({ $type: 'null' });
    default:
      return on({ [COMPARISONS[row.op]]: value() });
  }
}

export function toFilter({ combinator, rows }: VisualFilter, fields: MongoField[] = []): Json {
  const clauses = rows
    .filter((r) => r.field && !r.field.startsWith('$'))
    .map((r) => clause(r, fields.find((f) => f.path === r.field)?.types ?? []));
  if (clauses.length < 2) return clauses[0] ?? {};
  return { [`$${combinator}`]: clauses };
}

function parseCondition(field: string, condition: unknown): FilterRow[] | null {
  const row = (op: MongoOp, json?: unknown, value = json === undefined ? '' : valueText(json)): FilterRow => ({
    field, op, value, ...(json === undefined ? {} : { json }),
  });
  if (!isObject(condition) || wrapperOf(condition)) return [row('eq', condition)];
  const keys = Object.keys(condition);
  if (!keys.some((k) => k.startsWith('$'))) return [row('eq', condition)];
  if (keys.includes('$regex')) {
    const { $regex: pattern, $options: options, ...rest } = condition;
    if (typeof pattern !== 'string' || options !== 'i' || Object.keys(rest).length) return null;
    const start = pattern.startsWith('^');
    const body = start ? pattern.slice(1) : pattern;
    const text = unescapeRegex(body);
    return escapeRegex(text) === body ? [row(start ? 'startsWith' : 'contains', undefined, text)] : null;
  }
  const rows: FilterRow[] = [];
  for (const [op, v] of Object.entries(condition)) {
    const comparison = (Object.keys(COMPARISONS) as (keyof typeof COMPARISONS)[]).find((k) => COMPARISONS[k] === op);
    if (comparison) rows.push(row(comparison, v));
    else if (op === '$eq') rows.push(row('eq', v));
    else if (op === '$in' && Array.isArray(v)) rows.push({ ...row('in', v), value: v.map(valueText).join(', ') });
    else if (op === '$exists' && typeof v === 'boolean') rows.push(row(v ? 'exists' : 'notExists'));
    else if (op === '$type' && v === 'null') rows.push(row('isNull'));
    else return null;
  }
  return rows;
}

/** null : trop complexe pour les lignes, le filtre reste en JSON. */
export function fromFilter(text: string): VisualFilter | null {
  if (!text.trim()) return { combinator: 'and', rows: [] };
  if (unsafeInteger(text)) return null;
  let filter: unknown;
  try {
    filter = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(filter)) return null;
  const keys = Object.keys(filter);
  const combinator = keys.length === 1 && keys[0] === '$or' ? 'or' : 'and';
  const logical = keys.length === 1 && (keys[0] === '$or' || keys[0] === '$and') ? filter[keys[0]] : undefined;
  const clauses: unknown[] = Array.isArray(logical) ? logical : [filter];
  const rows: FilterRow[] = [];
  for (const c of clauses) {
    if (!isObject(c)) return null;
    const entries = Object.entries(c);
    if (entries.some(([k]) => k.startsWith('$'))) return null;
    const parsed = entries.map(([field, condition]) => parseCondition(field, condition));
    if (parsed.some((p) => !p)) return null;
    const flat = parsed.flatMap((p) => p!);
    // Sous un OU, plusieurs conditions dans une même branche ne tiennent pas sur une ligne.
    if (combinator === 'or' && flat.length !== 1) return null;
    rows.push(...flat);
  }
  return { combinator, rows };
}

const EQUALITY = ['$eq', '$in'];
/** Aucun index ne les sert utilement : inutile de les proposer. */
const UNINDEXED = ['$exists', '$not', '$where', '$expr', '$text', '$jsonSchema'];

/**
 * Index à proposer pour ce filtre et ce tri : les champs d'égalité, puis ceux du tri, puis ceux
 * de plage. Seules les conditions toujours vraies (ET) comptent.
 */
export function suggestIndex(filter: unknown, sort: { field: string; dir: 'asc' | 'desc' }[]): [string, 1 | -1][] {
  const equality: string[] = [];
  const range: string[] = [];
  const walk = (node: unknown) => {
    if (!isObject(node)) return;
    for (const [field, value] of Object.entries(node)) {
      if (field === '$and' && Array.isArray(value)) value.forEach(walk);
      if (field.startsWith('$')) continue;
      const operators = isObject(value) && !wrapperOf(value) ? Object.keys(value).filter((k) => k.startsWith('$')) : [];
      if (!operators.length || operators.every((o) => EQUALITY.includes(o))) equality.push(field);
      else if (!operators.some((o) => UNINDEXED.includes(o))) range.push(field);
    }
  };
  walk(filter);
  const keys = new Map<string, 1 | -1>();
  for (const field of equality) keys.set(field, 1);
  for (const { field, dir } of sort) if (!keys.has(field)) keys.set(field, dir === 'asc' ? 1 : -1);
  for (const field of range) if (!keys.has(field)) keys.set(field, 1);
  return [...keys];
}
