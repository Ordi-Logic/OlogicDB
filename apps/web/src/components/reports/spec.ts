// Manipulations d'un rapport en cours de saisie, sans affichage.
import type { ObjectDescription, ReportJoin, ReportRef, ReportSource, ReportSpec } from '@ologicdb/shared/model';

export const emptySource = (): ReportSource => ({ connectionId: '', db: '', name: '' });
export const emptyPair = () => ({ left: { source: 0, column: '' }, right: '' });

export const newSpec = (): ReportSpec => ({
  sources: [emptySource()],
  joins: [],
  columns: [],
  filters: [],
  groups: [],
  measures: [],
  sort: [],
  summaryOnly: false,
  title: '',
  subtitle: '',
  footer: '',
  paper: 'letter',
  landscape: false,
  currency: 'CAD',
});

/** Dans les listes déroulantes, une colonne est désignée par « n° de source:nom ». */
export const refValue = (r: ReportRef) => `${r.source}:${r.column}`;
export const toRef = (value: string): ReportRef => ({ source: Number(value.slice(0, value.indexOf(':'))), column: value.slice(value.indexOf(':') + 1) });

/** Retire ce qui ne tient plus après une modification : tri et graphique orphelins. */
export function tidy(spec: ReportSpec): ReportSpec {
  const chart = spec.chart && spec.groups.length && spec.measures.length
    ? { ...spec.chart, measure: Math.min(spec.chart.measure, spec.measures.length - 1) }
    : undefined;
  return { ...spec, chart, sort: spec.sort.filter((s) => s.column < spec.columns.length) };
}

export function removeColumn(spec: ReportSpec, index: number): ReportSpec {
  return {
    ...spec,
    columns: spec.columns.filter((_, i) => i !== index),
    sort: spec.sort.filter((s) => s.column !== index).map((s) => (s.column > index ? { ...s, column: s.column - 1 } : s)),
  };
}

export function moveColumn(spec: ReportSpec, index: number, step: -1 | 1): ReportSpec {
  const to = index + step;
  if (to < 0 || to >= spec.columns.length) return spec;
  const columns = [...spec.columns];
  [columns[index], columns[to]] = [columns[to]!, columns[index]!];
  const sort = spec.sort.map((s) => ({ ...s, column: s.column === index ? to : s.column === to ? index : s.column }));
  return { ...spec, columns, sort };
}

/** Oublie tout ce qui désigne une colonne d'une source ; `removed` retire aussi la source. */
function forget(spec: ReportSpec, source: number, removed: boolean): ReportSpec {
  const kept = <T extends ReportRef>(list: T[]) =>
    list.filter((r) => r.source !== source).map((r) => (removed && r.source > source ? { ...r, source: r.source - 1 } : r));
  // Tri : les positions suivent les colonnes retirées.
  let next = spec;
  for (let i = spec.columns.length - 1; i >= 0; i--) if (spec.columns[i]!.source === source) next = removeColumn(next, i);
  const joins = next.joins.map((join, i): ReportJoin => {
    // Le lien de la source elle-même, quand seule sa table change, repart de zéro.
    if (i + 1 === source) return { ...join, on: [emptyPair()] };
    const on = join.on.flatMap((pair) => {
      if (pair.left.source === source) return [];
      return [removed && pair.left.source > source ? { ...pair, left: { ...pair.left, source: pair.left.source - 1 } } : pair];
    });
    return { ...join, on: on.length ? on : [emptyPair()] };
  });
  return { ...next, joins, columns: kept(next.columns), filters: kept(next.filters), groups: kept(next.groups), measures: kept(next.measures) };
}

export function replaceSource(spec: ReportSpec, index: number, source: ReportSource): ReportSpec {
  const next = forget(spec, index, false);
  return tidy({ ...next, sources: next.sources.map((s, i) => (i === index ? source : s)) });
}

export function removeSource(spec: ReportSpec, index: number): ReportSpec {
  const next = forget(spec, index, true);
  const joins = next.joins.filter((_, i) => i !== Math.max(index - 1, 0));
  return tidy({ ...next, sources: next.sources.filter((_, i) => i !== index), joins });
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Lien proposé entre la source `index` et une précédente : clé étrangère dans un sens ou
 * dans l'autre, sinon noms de colonnes (`client_id` → `clients.id`, ou même nom finissant par « id »).
 */
export function suggestLink(sources: ReportSource[], described: (ObjectDescription | undefined)[], index: number): ReportJoin['on'] | null {
  const added = described[index];
  if (!added) return null;
  const sameBase = (a: number, b: number) => sources[a]!.connectionId === sources[b]!.connectionId && sources[a]!.db === sources[b]!.db;
  const earlier = described.slice(0, index).flatMap((d, i) => (d ? [{ d, i }] : []));
  const has = (d: ObjectDescription, name: string) => d.columns.find((c) => same(c.name, name))?.name;

  for (const { d, i } of earlier) {
    if (!sameBase(i, index)) continue;
    const points = (from: ObjectDescription, to: number) =>
      from.keys.find((k) => k.kind === 'foreign' && k.refTable && same(k.refTable, sources[to]!.name) && (!k.refSchema || same(k.refSchema, sources[to]!.schema ?? '')));
    const out = points(added, i);
    if (out?.refColumns?.length) return out.columns.map((column, n) => ({ left: { source: i, column: out.refColumns![n]! }, right: column }));
    const into = points(d, index);
    if (into?.refColumns?.length) return into.columns.map((column, n) => ({ left: { source: i, column }, right: into.refColumns![n]! }));
  }

  // `clients` → `client_id`, `client` → `client_id`.
  const foreign = (table: string) => [table, table.replace(/s$/i, '')].flatMap((t) => [`${t}_id`, `${t}id`]);
  for (const { d, i } of earlier) {
    const id = has(added, 'id') ?? has(added, '_id');
    for (const name of foreign(sources[index]!.name)) {
      const column = has(d, name);
      if (column && id) return [{ left: { source: i, column }, right: id }];
    }
    const theirs = has(d, 'id') ?? has(d, '_id');
    for (const name of foreign(sources[i]!.name)) {
      const column = has(added, name);
      if (column && theirs) return [{ left: { source: i, column: theirs }, right: column }];
    }
  }
  for (const { d, i } of earlier) {
    const column = d.columns.find((c) => /.id$/i.test(c.name) && c.name !== '_id' && has(added, c.name));
    if (column) return [{ left: { source: i, column: column.name }, right: has(added, column.name)! }];
  }
  return null;
}

/** Ce qui manque avant de pouvoir produire l'aperçu, dans l'ordre des étapes. */
export function missing(spec: ReportSpec): ('sources' | 'links' | 'columns')[] {
  const result: ('sources' | 'links' | 'columns')[] = [];
  if (spec.sources.some((s) => !s.name)) result.push('sources');
  if (spec.joins.some((j) => j.on.some((p) => !p.left.column || !p.right))) result.push('links');
  if (spec.summaryOnly ? !spec.measures.length && !spec.groups.length : !spec.columns.length) result.push('columns');
  return result;
}

/** Vrai quand le rapport sort d'une seule base : réservé à l'édition Pro. */
export const isFederated = (spec: ReportSpec) =>
  new Set(spec.sources.filter((s) => s.name).map((s) => JSON.stringify([s.connectionId, s.db]))).size > 1;
