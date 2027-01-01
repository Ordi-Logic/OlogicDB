import { readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';

/** Dossiers de travail des sauvegardes et des restaurations, créés par `mkdtemp`. */
const WORK_DIR = /^(backup|restore)-[A-Za-z0-9]{6}$/;

/** Supprime ceux qu'un arrêt brutal a laissés : antérieurs à `before`, ils ne servent plus. */
export async function removeLeftovers(dataDir: string, before: number): Promise<void> {
  for (const name of await readdir(dataDir)) {
    if (!WORK_DIR.test(name)) continue;
    const dir = path.join(dataDir, name);
    if ((await stat(dir)).mtimeMs < before) await rm(dir, { recursive: true, force: true });
  }
}
