import { mkdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { HttpError } from './errors';

const inside = (dir: string, file: string) => {
  const rel = path.relative(dir, file);
  return rel !== '' && !rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel);
};

/**
 * Résout un fichier SQLite et vérifie, liens symboliques compris, qu'il se trouve dans un dossier autorisé
 * et qu'il ne s'agit pas de la configuration d'OlogicDB.
 */
export function resolveSqlitePath(file: string, allowed: string[], dataDir: string): string {
  const candidate = path.resolve(allowed[0]!, file);
  if (!allowed.some((dir) => inside(dir, candidate))) throw new HttpError(403, 'sqlite_path_forbidden');
  for (const dir of allowed) mkdirSync(dir, { recursive: true });

  let real: string;
  try {
    real = realpathSync(candidate);
  } catch {
    throw new HttpError(404, 'sqlite_not_found');
  }
  const config = path.join(realpathSync(dataDir), 'config.sqlite');
  if (real === config || !allowed.some((dir) => inside(realpathSync(dir), real))) throw new HttpError(403, 'sqlite_path_forbidden');
  return real;
}
