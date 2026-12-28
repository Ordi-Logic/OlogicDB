import { DataError, NotFoundError, type DataErrorCode } from '@ologicdb/drivers';
import { HttpError } from './errors';

const STATUS: Record<DataErrorCode, number> = {
  row_not_found: 409, conflict: 409, not_editable: 400, invalid_column: 400, invalid_document: 400,
  invalid_query: 400, forbidden_statement: 403, cancelled: 400,
  unsupported_operation: 400, invalid_import: 400,
};

/** Appel au moteur distant : ses erreurs sont renvoyées telles quelles à l'utilisateur. */
export async function remote<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof HttpError) throw err;
    if (err instanceof NotFoundError) throw new HttpError(404, 'not_found');
    if (err instanceof DataError) throw new HttpError(STATUS[err.code], err.code, err.detail);
    const e = err as Error & { errors?: Error[] };
    throw new HttpError(422, 'database_error', e.message || e.errors?.[0]?.message);
  }
}
