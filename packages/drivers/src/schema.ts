import { SCHEMA_MAX_TABLES, type DatabaseSchema, type ObjectDescription } from '@ologicdb/shared/model';

type Ref = { schema?: string; name: string };

export interface CatalogObject {
  s?: string | null;
  n: string;
  view: unknown;
}

/**
 * Décrit les tables d'un catalogue, dans la session de l'appelant. `load` lit leur catalogue
 * en une fois et rend de quoi les décrire : une requête par table coûterait des centaines d'allers-retours.
 */
export async function readSchema(
  objects: CatalogObject[],
  load: (refs: Ref[]) => Promise<(ref: Ref) => ObjectDescription | Promise<ObjectDescription>>,
): Promise<DatabaseSchema> {
  const refs = objects.map((o) => ({ view: Number(o.view) === 1, ref: { ...(o.s ? { schema: o.s } : {}), name: o.n } }));
  const tables = refs.filter((r) => !r.view);
  const result: DatabaseSchema = {
    tables: [],
    views: refs.filter((r) => r.view).map((r) => r.ref),
    truncated: tables.length > SCHEMA_MAX_TABLES,
  };
  const kept = tables.slice(0, SCHEMA_MAX_TABLES).map((t) => t.ref);
  const describe = await load(kept);
  for (const ref of kept) {
    // Une table illisible ne doit pas cacher les autres.
    const described = await Promise.resolve().then(() => describe(ref)).catch(() => null);
    result.tables.push({ ...ref, ...(described ?? { columns: [], indexes: [], keys: [], unreadable: true }) });
  }
  return result;
}
