/** Arbre des collections MongoDB : règles de rangement, de tri et de filtre, sans dépendance. */
export interface MongoCollection {
  name: string;
  /** `collection`, `view` ou `timeseries`. */
  type: string;
  options?: { viewOn?: string };
  capped?: boolean;
}
export interface MongoCollectionList {
  collections: MongoCollection[];
  /** Le compte ne voit que les noms : les vues restent à la racine. */
  restricted: boolean;
}

export type CollectionNode = { kind: 'collection'; views: CollectionNode[] } & MongoCollection;
export type TreeItem = CollectionNode | { kind: 'bucket'; name: string };

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
/** Alphabétique sans casse ni accents, `item2` avant `item10`. */
export const sortCollections = <T extends { name: string }>(items: T[]) => [...items].sort((a, b) => collator.compare(a.name, b.name));

/** Collections internes du serveur et de la corbeille, masquées par défaut. */
export const isSystemCollection = (name: string) => name.startsWith('system.') || name.startsWith('_trash_');

/** L'ordre d'entrée est conservé : trier avant l'appel. */
export function groupCollections(cols: MongoCollection[]): TreeItem[] {
  const names = new Set(cols.map((c) => c.name));
  const buckets = new Set(
    [...names].filter((n) => n.endsWith('.files') && names.has(`${n.slice(0, -6)}.chunks`)).map((n) => n.slice(0, -6)),
  );
  const bucketOf = (n: string) => (n.endsWith('.files') ? n.slice(0, -6) : n.endsWith('.chunks') ? n.slice(0, -7) : null);
  const isBucketPart = (n: string) => {
    const b = bucketOf(n);
    return b !== null && buckets.has(b);
  };

  const nodes = new Map<string, CollectionNode>();
  for (const c of cols) if (!isBucketPart(c.name)) nodes.set(c.name, { kind: 'collection', ...c, views: [] });

  const parentOf = (c: MongoCollection) =>
    c.type === 'view' && c.options?.viewOn && c.options.viewOn !== c.name && nodes.has(c.options.viewOn) ? c.options.viewOn : null;
  const cyclic = (name: string) => {
    const seen = new Set([name]);
    for (let p = parentOf(nodes.get(name)!); p; p = parentOf(nodes.get(p)!)) {
      if (seen.has(p)) return true;
      seen.add(p);
    }
    return false;
  };

  const out: TreeItem[] = [];
  const seen = new Set<string>();
  for (const c of cols) {
    const b = bucketOf(c.name);
    if (b !== null && buckets.has(b)) {
      if (!seen.has(b)) {
        seen.add(b);
        out.push({ kind: 'bucket', name: b });
      }
      continue;
    }
    const node = nodes.get(c.name)!;
    const parent = parentOf(c);
    if (parent && !cyclic(c.name)) nodes.get(parent)!.views.push(node);
    else out.push(node);
  }
  return out;
}

export const matches = (name: string, filter: string) => name.toLowerCase().includes(filter.toLowerCase());

/** Ne garde que les éléments qui correspondent ou dont une vue descendante correspond. */
export function filterTree(items: TreeItem[], filter: string): TreeItem[] {
  return items.flatMap((item): TreeItem[] => {
    if (item.kind === 'bucket') {
      return [item.name, `${item.name}.files`, `${item.name}.chunks`].some((n) => matches(n, filter)) ? [item] : [];
    }
    const views = filterTree(item.views, filter) as CollectionNode[];
    return views.length || matches(item.name, filter) ? [{ ...item, views }] : [];
  });
}

/** Noms des ancêtres d'un élément, du plus haut au plus proche ; null s'il n'est pas dans l'arbre. */
export function ancestorsOf(items: TreeItem[], name: string): string[] | null {
  for (const item of items) {
    if (item.kind === 'bucket') {
      if (name === `${item.name}.files` || name === `${item.name}.chunks`) return [item.name];
      continue;
    }
    if (item.name === name) return [];
    const below = ancestorsOf(item.views, name);
    if (below) return [item.name, ...below];
  }
  return null;
}
