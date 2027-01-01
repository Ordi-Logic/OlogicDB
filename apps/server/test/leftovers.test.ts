import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { removeLeftovers } from '../src/leftovers';

describe('restes d’un arrêt brutal', () => {
  it('supprime les anciens dossiers de travail et rien d’autre', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'ologicdb-left-'));
    const dir = (name: string) => path.join(dataDir, name);
    for (const name of ['restore-Ab12Cd', 'backup-Ef34Gh', 'sqlite', 'restore-notes']) mkdirSync(dir(name));
    try {
      await removeLeftovers(dataDir, 0);
      expect(existsSync(dir('restore-Ab12Cd'))).toBe(true);
      await removeLeftovers(dataDir, Date.now() + 1000);
      expect(['restore-Ab12Cd', 'backup-Ef34Gh', 'sqlite', 'restore-notes'].map((n) => existsSync(dir(n)))).toEqual([false, false, true, true]);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
