import { BSON, EJSON } from 'bson';
import { DataError } from '../types';

/** Dates que l'écriture ISO représente exactement : années 1970 à 9999. */
const ISO_MAX = 253_402_300_799_999;

function simplify(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(simplify);
  if (!value || typeof value !== 'object') return value;
  const entries = Object.entries(value);
  if (entries.length === 1) {
    const [key, inner] = entries[0]!;
    if (key === '$numberInt') return Number(inner);
    if (key === '$numberDouble') {
      // Un réel à valeur entière garde son enveloppe, sinon il serait relu comme un entier.
      const n = Number(inner);
      return Number.isFinite(n) && !Number.isInteger(n) ? n : value;
    }
    if (key === '$date') {
      const ms = Number((inner as { $numberLong?: string }).$numberLong);
      return ms >= 0 && ms <= ISO_MAX ? { $date: new Date(ms).toISOString() } : value;
    }
  }
  return Object.fromEntries(entries.map(([k, v]) => [k, simplify(v)]));
}

/**
 * Extended JSON lisible et sans perte : les entiers 32 bits et les réels non entiers sont des
 * nombres ordinaires, tout le reste (Long, Decimal128, dates…) garde son type.
 * Les documents doivent avoir été lus avec `promoteValues: false`.
 */
export const stringify = (value: unknown, indent: number | undefined = 2) =>
  JSON.stringify(simplify(EJSON.serialize(value as object, { relaxed: false })), null, indent);

const TOKEN = /"(?:[^"\\]|\\.)*"|-?\d+(\.\d+)?([eE][+-]?\d+)?/g;

/** Entier écrit sans enveloppe et trop grand pour être lu exactement. */
export function unsafeInteger(text: string): string | undefined {
  for (const [token, fraction, exponent] of text.matchAll(TOKEN)) {
    if (token[0] !== '"' && !fraction && !exponent && !Number.isSafeInteger(Number(token))) return token;
  }
  return undefined;
}

/** Lit de l'Extended JSON en conservant les types ; lève une erreur plutôt que d'arrondir. */
export function parse(text: string): unknown {
  const big = unsafeInteger(text);
  if (big) throw new Error(`{"$numberLong": "${big}"}`);
  return EJSON.parse(text, { relaxed: false });
}

const INT64_MAX = 9_223_372_036_854_775_807n;

/** Valeur saisie dans un filtre ou lue d'un CSV : Extended JSON, ObjectId pour _id, sinon texte. */
export function parseValue(column: string, text: string): unknown {
  if (/(^|\.)_id$/.test(column) && /^[0-9a-f]{24}$/i.test(text)) return new BSON.ObjectId(text);
  if (/^-?\d+$/.test(text) && !Number.isSafeInteger(Number(text))) {
    const big = BigInt(text);
    return big <= INT64_MAX && big >= -INT64_MAX - 1n ? BSON.Long.fromBigInt(big) : text;
  }
  try {
    return parse(text);
  } catch {
    return text;
  }
}

/** Valeur d'une cellule de grille, à partir du JSON produit par `stringify`. */
export function cellValue(value: unknown): string | number | boolean | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object') return value as string | number | boolean;
  const entries = Object.entries(value);
  const [key, inner] = entries[0] ?? [];
  if (entries.length === 1 && (key === '$numberLong' || key === '$numberDouble')) {
    const n = Number(inner);
    return key === '$numberLong' && !Number.isSafeInteger(n) ? String(inner) : Number.isFinite(n) ? n : String(inner);
  }
  return JSON.stringify(value);
}

export function parseDocument(text: string | undefined): BSON.Document {
  let doc: unknown;
  try {
    doc = parse(text ?? '');
  } catch (err) {
    throw new DataError('invalid_document', (err as Error).message);
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc) || '_bsontype' in doc) throw new DataError('invalid_document');
  return doc as BSON.Document;
}
