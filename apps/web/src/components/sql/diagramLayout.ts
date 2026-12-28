import dagre from '@dagrejs/dagre';
import type { SchemaTable } from '@ologicdb/shared/model';

export const HEADER = 28;
export const LINE = 18;
/** Largeur moyenne d'un caractère : le SVG ne permet pas de mesurer le texte avant de le dessiner. */
const CHAR = 7;

export interface Box {
  table: SchemaTable;
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface Link {
  id: string;
  from: string;
  to: string;
  label: string;
  points: { x: number; y: number }[];
}
export interface Layout {
  boxes: Box[];
  links: Link[];
  width: number;
  height: number;
}

export const tableKey = (schema: string | undefined, name: string) => JSON.stringify([schema ?? '', name]);

function size(table: SchemaTable) {
  const title = (table.schema ? table.schema.length + 1 : 0) + table.name.length;
  const longest = Math.max(title, ...table.columns.map((c) => c.name.length + c.type.length + 5));
  return {
    width: Math.min(Math.max(longest * CHAR + 24, 160), 420),
    height: HEADER + table.columns.length * LINE + 8,
  };
}

/** Place les tables de gauche (qui référencent) à droite (référencées). */
export function layout(tables: SchemaTable[]): Layout {
  const graph = new dagre.graphlib.Graph({ multigraph: true });
  graph.setGraph({ rankdir: 'LR', nodesep: 32, ranksep: 90, marginx: 20, marginy: 20 });
  graph.setDefaultEdgeLabel(() => ({}));

  const known = new Map(tables.map((t) => [tableKey(t.schema, t.name), t]));
  // SQLite accepte une référence écrite avec une autre casse.
  const folded = new Map(tables.map((t) => [tableKey(t.schema, t.name).toLowerCase(), tableKey(t.schema, t.name)]));
  for (const [key, table] of known) graph.setNode(key, size(table));

  const links: Omit<Link, 'points'>[] = [];
  for (const [from, table] of known) {
    for (const [i, key] of table.keys.entries()) {
      if (key.kind !== 'foreign' || !key.refTable) continue;
      const wanted = tableKey(key.refSchema ?? table.schema, key.refTable);
      const to = known.has(wanted) ? wanted : folded.get(wanted.toLowerCase());
      // Table hors de la sélection, ou d'une autre base : pas de flèche.
      if (!to) continue;
      const id = `${from}#${i}`;
      const label = `${key.columns.join(', ')} → ${key.refTable}${key.refColumns?.length ? ` (${key.refColumns.join(', ')})` : ''}`;
      links.push({ id, from, to, label });
      if (from !== to) graph.setEdge(from, to, {}, id);
    }
  }

  dagre.layout(graph);
  const boxes = [...known].map(([key, table]) => {
    const node = graph.node(key) as { x: number; y: number; width: number; height: number };
    return { table, x: node.x - node.width / 2, y: node.y - node.height / 2, width: node.width, height: node.height };
  });
  const boxOf = new Map(boxes.map((b) => [tableKey(b.table.schema, b.table.name), b]));
  const placed = links.map((link): Link => {
    if (link.from === link.to) {
      // Auto-référence : une boucle sur le bord droit.
      const b = boxOf.get(link.from)!;
      const right = b.x + b.width;
      return { ...link, points: [{ x: right, y: b.y + 8 }, { x: right + 28, y: b.y + 8 }, { x: right + 28, y: b.y + 30 }, { x: right, y: b.y + 30 }] };
    }
    const edge = graph.edge({ v: link.from, w: link.to, name: link.id }) as { points: Link['points'] };
    return { ...link, points: edge.points };
  });
  const bounds = graph.graph() as { width?: number; height?: number };
  return {
    boxes,
    links: placed,
    width: Math.max(0, bounds.width ?? 0, ...placed.flatMap((l) => l.points.map((p) => p.x + 8))),
    height: Math.max(0, bounds.height ?? 0),
  };
}
