import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Vault } from '../crypto';
import { mongoRepository } from './mongo';
import { sqliteRepository } from './sqlite';
import type { ConfigRepository } from './types';

export * from './types';

export type StoreChoice = { type: 'sqlite' } | { type: 'mongodb'; uri: string; database: string };

/** Fichier écrit à l'installation : indique où se trouve la configuration. */
type Bootstrap = { type: 'sqlite' } | { type: 'mongodb'; uriEnc: string; database: string };

const bootstrapFile = (dataDir: string) => path.join(dataDir, 'bootstrap.json');

export function openStore(dataDir: string, choice: StoreChoice): Promise<ConfigRepository> | ConfigRepository {
  return choice.type === 'sqlite'
    ? sqliteRepository(path.join(dataDir, 'config.sqlite'))
    : mongoRepository(choice.uri, choice.database);
}

export function readBootstrap(dataDir: string, vault: Vault): StoreChoice | null {
  let raw: string;
  try {
    raw = readFileSync(bootstrapFile(dataDir), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  const b = JSON.parse(raw) as Bootstrap;
  return b.type === 'sqlite' ? b : { type: 'mongodb', uri: vault.decrypt(b.uriEnc, 'bootstrap'), database: b.database };
}

export function writeBootstrap(dataDir: string, vault: Vault, choice: StoreChoice): void {
  const b: Bootstrap =
    choice.type === 'sqlite' ? choice : { type: 'mongodb', uriEnc: vault.encrypt(choice.uri, 'bootstrap'), database: choice.database };
  const tmp = `${bootstrapFile(dataDir)}.tmp`;
  writeFileSync(tmp, JSON.stringify(b, null, 2), { mode: 0o600 });
  renameSync(tmp, bootstrapFile(dataDir));
}
