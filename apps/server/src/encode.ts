import type { RawPage, RawSet, RawValue } from '@ologicdb/drivers';
import { toCsvText, type Cell, type DataPage, type ResultSet } from '@ologicdb/shared';

/** Au-delà, la grille n'affiche qu'un aperçu et la valeur n'est pas modifiable. */
const MAX_TEXT = 20_000;
const MAX_DOCUMENT = 1_000_000;

function cell(value: RawValue): Cell {
  if (Buffer.isBuffer(value)) return { binary: value.length };
  if (typeof value === 'string' && value.length > MAX_TEXT) return { truncated: value.slice(0, 500) };
  return value;
}

export const toDataPage = ({ documents, ...page }: RawPage): DataPage => ({
  ...page,
  rows: page.rows.map((row) => row.map(cell)),
  ...(documents ? { documents: documents.map((d) => (d.length > MAX_DOCUMENT ? null : d)) } : {}),
});

const plain = (value: RawValue) => (Buffer.isBuffer(value) ? value.toString('base64') : value);

export const toCsv = ({ columns, rows }: RawPage) =>
  toCsvText(columns.map((c) => c.name), rows.map((r) => r.map(plain)));

export const toResultSet = (set: RawSet): ResultSet => ({ ...set, rows: set.rows.map((row) => row.map(cell)) });

/** MongoDB : les documents complets en Extended JSON. SQL : un objet par ligne. */
export function toJson({ columns, rows, documents }: RawPage): string {
  if (documents) return `[\n${documents.join(',\n')}\n]\n`;
  return JSON.stringify(rows.map((row) => Object.fromEntries(columns.map((c, i) => [c.name, plain(row[i]!)]))), null, 2);
}
