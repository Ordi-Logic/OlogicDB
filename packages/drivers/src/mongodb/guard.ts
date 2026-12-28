import { SYSTEM_DATABASES, WRITE_STAGES } from '@ologicdb/shared/model';
import { DataError, type DocumentUser } from '../types';

/** Exécutent du JavaScript sur le serveur. */
const CODE = ['$where', '$function', '$accumulator'];
/** Sans précision, le moins de droits. */
export const NO_RIGHTS: DocumentUser = { admin: false, write: false };

/** Refuse, où qu'ils soient imbriqués, les opérateurs que ces droits n'autorisent pas. */
export function assertSafe(value: unknown, user: DocumentUser): void {
  if (!value || typeof value !== 'object' || '_bsontype' in value) return;
  for (const [key, inner] of Object.entries(value)) {
    if (!user.admin && CODE.includes(key)) throw new DataError('forbidden_statement', key);
    if (!user.write && WRITE_STAGES.includes(key)) throw new DataError('forbidden_statement', key);
    assertSafe(inner, user);
  }
}

/** Commande brute : les mêmes règles, et ce qu'aucun opérateur ne signale. */
export function assertSafeCommand(database: string, command: Record<string, unknown>, user: DocumentUser): void {
  assertSafe(command, user);
  const name = Object.keys(command)[0]?.toLowerCase() ?? '';
  if (!user.admin && (name === 'mapreduce' || name === '$eval' || name === 'eval')) throw new DataError('forbidden_statement', name);
  if (name === 'dropdatabase' && SYSTEM_DATABASES.includes(database)) throw new DataError('forbidden_statement', database);
}
