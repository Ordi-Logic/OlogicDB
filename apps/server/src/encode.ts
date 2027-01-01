import type { RawExport, RawPage, RawSet, RawValue } from '@ologicdb/drivers';
import { csvField, toCsvText, type Cell, type DataPage, type ResultSet } from '@ologicdb/shared';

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

/** Le même texte que `toCsv`, écrit paquet par paquet. */
export async function* csvStream({ columns, rows }: RawExport) {
  const line = (values: unknown[]) => `${values.map(csvField).join(',')}\r\n`;
  yield `\uFEFF${line(columns)}`;
  for await (const batch of rows) yield batch.map((r) => line(r.map(plain))).join('');
}

/** Le même texte que `toJson`, écrit paquet par paquet. */
export async function* jsonStream({ columns, rows }: RawExport) {
  let separator = '[\n  ';
  for await (const batch of rows) {
    // Les retours à la ligne des valeurs sont échappés : seuls ceux de la mise en page sont indentés.
    const objects = batch.map((row) => JSON.stringify(Object.fromEntries(columns.map((c, i) => [c, plain(row[i]!)])), null, 2).replaceAll('\n', '\n  '));
    yield separator + objects.join(',\n  ');
    separator = ',\n  ';
  }
  yield separator.startsWith('[') ? '[]' : '\n]';
}

export const toResultSet = (set: RawSet): ResultSet => ({ ...set, rows: set.rows.map((row) => row.map(cell)) });

/** MongoDB : les documents complets en Extended JSON. SQL : un objet par ligne. */
export function toJson({ columns, rows, documents }: RawPage): string {
  if (documents) return `[\n${documents.join(',\n')}\n]\n`;
  return JSON.stringify(rows.map((row) => Object.fromEntries(columns.map((c, i) => [c.name, plain(row[i]!)]))), null, 2);
}
