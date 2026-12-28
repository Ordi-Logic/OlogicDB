import { DataError, type ImportRow } from '@ologicdb/drivers';
import { IMPORT_MAX_ROWS, unsafeInteger, type Scalar } from '@ologicdb/shared';

/** RFC 4180 : guillemets doublés, retours à la ligne dans les champs. `null` : champ vide non cité. */
export function parseCsv(text: string): (string | null)[][] {
  const rows: (string | null)[][] = [];
  let row: (string | null)[] = [];
  const source = text.replace(/^\uFEFF/, '');
  // Un champ cité, ou tout jusqu'au prochain séparateur.
  const field = /"((?:[^"]|"")*)"|([^,\r\n]*)/y;
  let i = 0;
  while (i < source.length) {
    field.lastIndex = i;
    const [whole, quoted, plain] = field.exec(source)!;
    if (quoted === undefined && plain!.startsWith('"')) throw new DataError('invalid_import', 'CSV: "');
    row.push(quoted !== undefined ? quoted.replaceAll('""', '"') : plain || null);
    i += whole.length;
    if (source[i] === ',') {
      // Une virgule finale annonce un dernier champ vide.
      if (++i === source.length) row.push(null);
      else continue;
    } else if (i < source.length && source[i] !== '\r' && source[i] !== '\n') {
      throw new DataError('invalid_import', `CSV: ${rows.length + 1}`);
    }
    if (source[i] === '\r') i++;
    if (source[i] === '\n') i++;
    rows.push(row);
    row = [];
  }
  return rows;
}

/** Retire l'apostrophe ajoutée à l'export pour neutraliser les formules des tableurs. */
const restore = (value: string | null) => (value !== null && /^'[=+\-@\t\r]/.test(value) ? value.slice(1) : value);

function fromCsv(content: string): ImportRow[] {
  const [header, ...lines] = parseCsv(content);
  if (!header || header.some((h) => !h)) throw new DataError('invalid_import', 'CSV: en-tête');
  const columns = header as string[];
  if (new Set(columns).size !== columns.length) throw new DataError('invalid_import', 'CSV: colonnes en double');
  return lines.map((line, i) => {
    if (line.length !== columns.length) throw new DataError('invalid_import', `CSV: ${i + 2}`);
    return Object.fromEntries(columns.map((c, j) => [c, restore(line[j]!)]));
  });
}

function fromJson(content: string, documents: boolean): ImportRow[] {
  // Relire ce JSON arrondirait ces entiers sans prévenir.
  const big = unsafeInteger(content);
  if (big) throw new DataError('invalid_import', `JSON: ${big}`);
  let value: unknown;
  try {
    value = JSON.parse(content.replace(/^\uFEFF/, ''));
  } catch (err) {
    throw new DataError('invalid_import', `JSON: ${(err as Error).message}`);
  }
  if (!Array.isArray(value) || value.some((v) => !v || typeof v !== 'object' || Array.isArray(v))) {
    throw new DataError('invalid_import', 'JSON: [ {…}, … ]');
  }
  return (value as Record<string, unknown>[]).map((row) => {
    // MongoDB : le document est relu en Extended JSON par l'adaptateur.
    if (documents) return { document: JSON.stringify(row) };
    return Object.fromEntries(
      Object.entries(row).map(([k, v]): [string, Scalar] => [k, v !== null && typeof v === 'object' ? JSON.stringify(v) : (v as Scalar)]),
    );
  });
}

/** Un document par ligne ; chacun est lu à l'insertion, où son erreur est rapportée. */
const fromNdjson = (content: string): ImportRow[] =>
  content.replace(/^\uFEFF/, '').split('\n').flatMap((line) => (line.trim() ? [{ document: line.trim() }] : []));

export function detectFormat(content: string): 'csv' | 'json' | 'ndjson' {
  const start = content.replace(/^\uFEFF/, '').trimStart()[0];
  return start === '[' ? 'json' : start === '{' ? 'ndjson' : 'csv';
}

export function parseImport(content: string, format: 'csv' | 'json' | 'ndjson', documents: boolean): ImportRow[] {
  const rows = format === 'csv' ? fromCsv(content) : format === 'ndjson' ? fromNdjson(content) : fromJson(content, documents);
  if (rows.length > IMPORT_MAX_ROWS) throw new DataError('invalid_import', `> ${IMPORT_MAX_ROWS}`);
  return rows;
}
