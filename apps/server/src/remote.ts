import { DataError, NotFoundError, type DataErrorCode } from '@ologicdb/drivers';
import { HttpError } from './errors';

const STATUS: Record<DataErrorCode, number> = {
  row_not_found: 409, conflict: 409, not_editable: 400, invalid_column: 400, invalid_document: 400,
  invalid_query: 400, forbidden_statement: 403, cancelled: 400,
  unsupported_operation: 400, invalid_import: 400,
  not_explainable: 400, restore_conflict: 409, backup_exists: 409, invalid_archive: 400, tool_failed: 422,
};

/** URI affichable : mot de passe et options secrètes remplacés. */
export function maskUri(uri: string): string {
  return uri
    .replace(/^([a-z+]+:\/\/)(.*)@/i, (_, scheme: string, userinfo: string) => `${scheme}${userinfo.split(':')[0]}${userinfo.includes(':') ? ':***' : ''}@`)
    .replace(/([?&](?:[a-z]*password|authMechanismProperties)=)[^&#]*/gi, '$1***');
}

/** Appel au moteur distant : ses erreurs sont renvoyées telles quelles à l'utilisateur. */
export async function remote<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof HttpError) throw err;
    if (err instanceof NotFoundError) throw new HttpError(404, 'not_found');
    if (err instanceof DataError) throw new HttpError(STATUS[err.code], err.code, err.detail);
    const e = err as Error & { errors?: Error[] };
    // Un message d'erreur ne doit pas reprendre les identifiants d'une URI.
    const detail = (e.message || e.errors?.[0]?.message)?.replace(/(mongodb(?:\+srv)?:\/\/)\S*@/gi, '$1***@');
    throw new HttpError(422, 'database_error', detail);
  }
}
