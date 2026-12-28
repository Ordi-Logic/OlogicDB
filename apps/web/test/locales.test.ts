import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '../src/locales/en.json';
import fr from '../src/locales/fr.json';

const keys = (o: object, prefix = ''): string[] =>
  Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v, `${prefix}${k}.`) : [`${prefix}${k}`]));

describe('traductions', () => {
  it('a les mêmes clés en français et en anglais', () => {
    expect(keys(fr).sort()).toEqual(keys(en).sort());
  });

  it('traduit chaque code d’erreur émis par le serveur', () => {
    const dir = path.resolve(__dirname, '../../server/src');
    const sources = (readdirSync(dir, { recursive: true }) as string[])
      .filter((f) => f.endsWith('.ts'))
      .map((f) => readFileSync(path.join(dir, f), 'utf8'))
      .join('\n');
    const codes = [...sources.matchAll(/HttpError\(\d+, '(\w+)'|error: '(\w+)'/g)].map((m) => m[1] ?? m[2]!);
    expect(codes.length).toBeGreaterThan(10);
    for (const code of codes) expect(Object.keys(fr.errors), code).toContain(code);
    // Les erreurs de données sont relayées par remote.ts à partir de cette table.
    const data = /STATUS: Record<DataErrorCode, number> = \{([^}]*)\}/.exec(sources)![1]!;
    for (const [, code] of data.matchAll(/(\w+):/g)) expect(Object.keys(fr.errors), code).toContain(code!);
  });
});
