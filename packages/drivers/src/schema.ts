import { SCHEMA_MAX_TABLES, type DatabaseSchema, type ObjectDescription } from '@ologicdb/shared/model';

export interface CatalogObject {
  s?: string | null;
  n: string;
  view: unknown;
}

/** Décrit une à une les tables d'un catalogue, dans la session de l'appelant. */
export async function readSchema(
  objects: CatalogObject[],
  describe: (ref: { schema?: string; name: string }) => Promise<ObjectDescription>,
): Promise<DatabaseSchema> {
  const refs = objects.map((o) => ({ view: Number(o.view) === 1, ref: { ...(o.s ? { schema: o.s } : {}), name: o.n } }));
  const tables = refs.filter((r) => !r.view);
  const result: DatabaseSchema = {
    tables: [],
    views: refs.filter((r) => r.view).map((r) => r.ref),
    truncated: tables.length > SCHEMA_MAX_TABLES,
  };
  for (const { ref } of tables.slice(0, SCHEMA_MAX_TABLES)) {
    // Une table illisible ne doit pas cacher les autres.
    const described = await describe(ref).catch(() => null);
    result.tables.push({ ...ref, ...(described ?? { columns: [], indexes: [], keys: [], unreadable: true }) });
  }
  return result;
}
