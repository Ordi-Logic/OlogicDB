import { DataError } from '../types';

/** Exécutent du JavaScript sur le serveur. */
const CODE = ['$where', '$function', '$accumulator'];

/** Refuse ces opérateurs où qu'ils soient imbriqués. */
export function assertSafe(value: unknown, { admin }: { admin: boolean }): void {
  if (admin || !value || typeof value !== 'object' || '_bsontype' in value) return;
  for (const [key, inner] of Object.entries(value)) {
    if (CODE.includes(key)) throw new DataError('forbidden_statement', key);
    assertSafe(inner, { admin });
  }
}
