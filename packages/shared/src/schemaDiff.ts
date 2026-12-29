import type { ColumnInfo, DatabaseSchema, Engine, IndexInfo, KeyInfo, SchemaTable } from './model';

export type DifferenceKind = 'table' | 'view' | 'column' | 'index' | 'primary' | 'unique' | 'foreign';
/** `missing` : absent de la cible ; `extra` : absent de la source. */
export type DifferenceStatus = 'missing' | 'extra' | 'changed';

export interface Difference {
  kind: DifferenceKind;
  status: DifferenceStatus;
  schema?: string;
  table: string;
  /** Colonne, ou colonnes d'un index ou d'une clé ; vide pour une table ou une vue. */
  name: string;
  source?: string;
  target?: string;
}
/** Avec, pour le script, l'objet de la source (ou de la cible s'il n'existe que là). */
export interface DetailedDifference extends Difference {
  object: { table?: SchemaTable; column?: ColumnInfo; index?: IndexInfo; key?: KeyInfo };
}
export interface SchemaComparison {
  differences: Difference[];
  /** Script proposé pour la cible ; vide s'il n'y a aucune différence. */
  script: string;
  /** Une des bases dépasse la limite de tables : la comparaison est partielle. */
  truncated: boolean;
}

/** PostgreSQL et Oracle distinguent la casse des noms d'une base à l'autre. */
const folding = (engine: Engine) => (engine === 'postgres' || engine === 'oracle' ? (s: string) => s : (s: string) => s.toLowerCase());
/** Les index PostgreSQL arrivent comme du SQL, les clés comme des noms. */
export const bare = (column: string) => column.replace(/^"(.*)"$/, '$1').replaceAll('""', '"');

function typeOf(engine: Engine, type: string): string {
  const lower = type.toLowerCase();
  // MariaDB et les anciens MySQL ajoutent une largeur d'affichage sans effet.
  return engine === 'mysql' || engine === 'mariadb' ? lower.replace(/\b(tinyint|smallint|mediumint|int|bigint)\(\d+\)/, '$1') : lower;
}

const defaultOf = (column: ColumnInfo) =>
  column.autoIncrement ? 'auto' : (column.defaultSql ?? column.default ?? '').replace(/current_timestamp(\(\))?/gi, 'current_timestamp');

const describeColumn = (c: ColumnInfo) =>
  [c.type, c.nullable ? 'null' : 'not null', c.autoIncrement ? 'auto' : c.default !== null ? `default ${c.defaultSql ?? c.default}` : '']
    .filter(Boolean)
    .join(' ');

interface Constraint {
  kind: 'index' | 'primary' | 'unique' | 'foreign';
  name: string;
  signature: string;
  object: DetailedDifference['object'];
}

/** Index et clés d'une table, comparés par ce qu'ils couvrent : leurs noms diffèrent souvent. */
function constraints(table: SchemaTable, fold: (s: string) => string): Map<string, Constraint> {
  const found = new Map<string, Constraint>();
  const add = (kind: Constraint['kind'], columns: string[], object: Constraint['object'], suffix = '') => {
    const name = columns.map(bare).join(', ') + suffix;
    const signature = `${kind}:${fold(name)}`;
    if (!found.has(signature)) found.set(signature, { kind, name, signature, object });
  };
  for (const key of table.keys) {
    if (key.kind === 'primary') add('primary', key.columns, { key });
    if (key.kind === 'unique') add('unique', key.columns, { key });
    if (key.kind === 'foreign') {
      const ref = [key.refSchema, key.refTable].filter(Boolean).join('.');
      add('foreign', key.columns, { key }, ` → ${ref}${key.refColumns?.length ? ` (${key.refColumns.join(', ')})` : ''}`);
    }
  }
  const primary = table.keys.find((k) => k.kind === 'primary')?.columns.map((c) => fold(c)).join(', ');
  for (const index of table.indexes) {
    if (index.primary) continue;
    // Une contrainte d'unicité a son index : il ne compte qu'une fois.
    if (index.unique) {
      if (index.columns.map((c) => fold(bare(c))).join(', ') !== primary) add('unique', index.columns, { index });
    } else add('index', index.columns, { index });
  }
  return found;
}

export function compareSchemas(engine: Engine, source: DatabaseSchema, target: DatabaseSchema): DetailedDifference[] {
  const fold = folding(engine);
  const id = (o: { schema?: string; name: string }) => fold(JSON.stringify([o.schema ?? '', o.name]));
  const result: DetailedDifference[] = [];
  const at = (o: { schema?: string; name: string }) => ({ ...(o.schema ? { schema: o.schema } : {}), table: o.name });

  const targets = new Map(target.tables.map((t) => [id(t), t]));
  const sources = new Set(source.tables.map(id));

  for (const table of source.tables) {
    const other = targets.get(id(table));
    if (!other) {
      result.push({ kind: 'table', status: 'missing', ...at(table), name: '', object: { table } });
      continue;
    }
    if (table.unreadable || other.unreadable) continue;

    const columns = new Map(other.columns.map((c) => [fold(c.name), c]));
    for (const column of table.columns) {
      const found = columns.get(fold(column.name));
      columns.delete(fold(column.name));
      if (!found) {
        result.push({ kind: 'column', status: 'missing', ...at(other), name: column.name, source: describeColumn(column), object: { column } });
      } else if (
        typeOf(engine, column.type) !== typeOf(engine, found.type) ||
        column.nullable !== found.nullable ||
        defaultOf(column) !== defaultOf(found)
      ) {
        result.push({ kind: 'column', status: 'changed', ...at(other), name: column.name, source: describeColumn(column), target: describeColumn(found), object: { column } });
      }
    }
    for (const column of columns.values()) {
      result.push({ kind: 'column', status: 'extra', ...at(other), name: column.name, target: describeColumn(column), object: { column } });
    }

    const theirs = constraints(other, fold);
    for (const constraint of constraints(table, fold).values()) {
      if (!theirs.delete(constraint.signature)) {
        result.push({ kind: constraint.kind, status: 'missing', ...at(other), name: constraint.name, object: constraint.object });
      }
    }
    for (const constraint of theirs.values()) {
      result.push({ kind: constraint.kind, status: 'extra', ...at(other), name: constraint.name, object: constraint.object });
    }
  }
  for (const table of target.tables) {
    if (!sources.has(id(table))) result.push({ kind: 'table', status: 'extra', ...at(table), name: '', object: { table } });
  }

  const views = new Set(target.views.map(id));
  for (const view of source.views) {
    if (!views.delete(id(view))) result.push({ kind: 'view', status: 'missing', ...at(view), name: '', object: {} });
  }
  for (const view of target.views) {
    if (views.has(id(view))) result.push({ kind: 'view', status: 'extra', ...at(view), name: '', object: {} });
  }
  return result;
}
