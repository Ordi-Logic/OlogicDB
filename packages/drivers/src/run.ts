import type { TableColumns } from '@ologicdb/shared';
import { groupBy } from './group';
import { DataError, TIMEOUT_MS, type ConnectionConfig, type RawSet, type RawValue } from './types';

/** Valeur d'un catalogue en nombre ; les grands entiers arrivent en texte. */
export const numberOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
/** Identifiant de session : il est recopié dans une instruction, donc entier et rien d'autre. */
export function sessionId(id: string): number {
  if (!/^\d{1,10}$/.test(id)) throw new DataError('invalid_query');
  return Number(id);
}

export const queryTimeout = (config: ConnectionConfig) => config.timeoutMs ?? TIMEOUT_MS;

/** Accumule au plus `maxRows` lignes ; les suivantes sont lues puis abandonnées. */
export function collector(maxRows: number) {
  return {
    set: (columns: string[]): RawSet => ({ columns, rows: [], truncated: false }),
    add(set: RawSet, row: RawValue[]) {
      if (set.rows.length < maxRows) set.rows.push(row);
      else set.truncated = true;
    },
  };
}

/** Appelle `cancel` si le client abandonne, et le signale comme tel. */
export async function cancellable<T>(signal: AbortSignal | undefined, cancel: () => unknown, run: () => Promise<T>): Promise<T> {
  if (signal?.aborted) throw new DataError('cancelled');
  const abort = () => void Promise.resolve(cancel()).catch(() => {});
  signal?.addEventListener('abort', abort, { once: true });
  try {
    const result = await run();
    // Certains moteurs « réussissent » une requête tuée (SLEEP sous MySQL).
    if (signal?.aborted) throw new DataError('cancelled');
    return result;
  } catch (err) {
    if (signal?.aborted) throw new DataError('cancelled');
    throw err;
  } finally {
    signal?.removeEventListener('abort', abort);
  }
}

export const toTables = (rows: { s?: string | null; t: string; c: string; y?: string | null }[]): TableColumns[] =>
  groupBy(
    rows,
    (r) => JSON.stringify([r.s, r.t]),
    (r): TableColumns => ({ ...(r.s ? { schema: r.s } : {}), name: r.t, columns: [], types: [] }),
    (table, r) => {
      table.columns.push(r.c);
      table.types!.push(r.y ?? '');
    },
  );
