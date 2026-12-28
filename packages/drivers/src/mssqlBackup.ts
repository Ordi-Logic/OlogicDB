import type sql from 'mssql';
import { DataError, type ServerBackupAccess } from './types';

type Run = <T>(fn: (request: () => sql.Request) => Promise<T>) => Promise<T>;

const quote = (id: string) => `[${id.replaceAll(']', ']]')}]`;
const text = (value: string) => `N'${value.replaceAll("'", "''")}'`;

async function exists(request: () => sql.Request, file: string): Promise<boolean> {
  const result = await request().batch(`exec master.dbo.xp_fileexist ${text(file)}`);
  return Object.values((result.recordset[0] ?? {}) as Record<string, number>)[0] === 1;
}

interface BackupFile {
  LogicalName: string;
  /** `D` : données, `L` : journal. */
  Type: string;
}

/** `BACKUP` et `RESTORE` : le fichier est sur le serveur SQL, à un chemin qu'il peut atteindre. */
export function mssqlBackup(run: Run): ServerBackupAccess {
  return {
    backup: (database, file) =>
      run(async (request) => {
        // Sans cela, la sauvegarde s'ajouterait à un fichier existant et une restauration lirait l'ancienne.
        if (await exists(request, file)) throw new DataError('backup_exists', file);
        await request().batch(`backup database ${quote(database)} to disk = ${text(file)} with copy_only, checksum`);
      }),

    restore: (database, file, { replace }) =>
      run(async (request) => {
        const found = (await request().batch(`select database_id as id from sys.databases where name = ${text(database)}`)).recordset;
        const present = found.length > 0;
        if (present && !replace) throw new DataError('restore_conflict', database);

        const contents = (await request().batch(`restore filelistonly from disk = ${text(file)}`)).recordset as unknown as BackupFile[];
        // Les fichiers d'une base remplacée sont repris ; sinon ils vont dans le dossier par défaut du serveur.
        const current = (await request().batch(
          `select type, physical_name as path from sys.master_files where database_id = db_id(${text(database)}) order by file_id`,
        )).recordset as unknown as { type: number; path: string }[];
        const [defaults] = (await request().batch(
          "select cast(serverproperty('InstanceDefaultDataPath') as nvarchar(512)) as data, cast(serverproperty('InstanceDefaultLogPath') as nvarchar(512)) as log",
        )).recordset as unknown as { data: string; log: string }[];
        const free = { D: current.filter((f) => f.type === 0).map((f) => f.path), L: current.filter((f) => f.type === 1).map((f) => f.path) };
        const stem = database.replace(/[^\p{L}\p{N}_-]/gu, '_');
        const moves = contents.map((f, i) => {
          const log = f.Type === 'L';
          const kept = free[log ? 'L' : 'D'].shift();
          const target = kept ?? `${log ? defaults!.log : defaults!.data}${stem}_${i}.${log ? 'ldf' : i ? 'ndf' : 'mdf'}`;
          return `move ${text(f.LogicalName)} to ${text(target)}`;
        });

        // Les sessions ouvertes sur la base empêcheraient de la remplacer.
        if (present) await request().batch(`alter database ${quote(database)} set single_user with rollback immediate`);
        try {
          await request().batch(
            `restore database ${quote(database)} from disk = ${text(file)} with ${[...moves, ...(present ? ['replace'] : [])].join(', ')}`,
          );
        } finally {
          // Après un échec, la base d'origine doit redevenir accessible à tous.
          await request().batch(`if db_id(${text(database)}) is not null alter database ${quote(database)} set multi_user`).catch(() => {});
        }
      }),
  };
}
