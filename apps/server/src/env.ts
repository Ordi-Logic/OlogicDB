import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Racine du dépôt, identique depuis src/ et dist/. */
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

export interface Env {
  dataDir: string;
  secret?: string;
  /** Dossiers dans lesquels les connexions SQLite peuvent ouvrir des fichiers. */
  sqliteDirs: string[];
  secureCookie: boolean;
  /** Nombre de proxys de confiance devant le serveur ; 0 : aucun. */
  trustProxy: number;
  webDir: string;
  /** Dossier de mongodump et mongorestore ; sinon, ceux du PATH. */
  mongoTools?: string;
  /** Dossier de pg_dump, mariadb-dump et des clients ; sinon, ceux du PATH. */
  sqlTools?: string;
  /** Envois à OlogicLicensing ; `OLOGICDB_LICENSING=off` les coupe. */
  checkin: boolean;
  installType: 'docker' | 'standalone' | 'desktop';
}

export function loadEnv(vars: NodeJS.ProcessEnv = process.env): Env {
  const dataDir = path.resolve(vars.OLOGICDB_DATA_DIR ?? path.join(ROOT, 'data'));
  return {
    dataDir,
    secret: vars.OLOGICDB_SECRET,
    sqliteDirs: (vars.OLOGICDB_SQLITE_DIRS?.split(path.delimiter).filter(Boolean) ?? [path.join(dataDir, 'sqlite')]).map((d) =>
      path.resolve(d),
    ),
    secureCookie: vars.OLOGICDB_SECURE_COOKIE === '1',
    trustProxy: /^[1-9]$/.test(vars.OLOGICDB_TRUST_PROXY ?? '') ? Number(vars.OLOGICDB_TRUST_PROXY) : 0,
    webDir: path.join(ROOT, 'apps/web/dist'),
    mongoTools: vars.OLOGICDB_MONGO_TOOLS || undefined,
    sqlTools: vars.OLOGICDB_SQL_TOOLS || undefined,
    checkin: vars.OLOGICDB_LICENSING !== 'off',
    installType: vars.OLOGICDB_INSTALL_TYPE === 'docker' ? 'docker' : 'standalone',
  };
}
