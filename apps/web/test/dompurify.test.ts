import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import config from '../vite.config';

const monaco = path.resolve(path.dirname(createRequire(import.meta.url).resolve('monaco-editor/editor/editor.api.js')), '..');

describe('DOMPurify de Monaco', () => {
  it('redirige chaque import de la copie embarquée vers le paquet', () => {
    const imports = (readdirSync(monaco, { recursive: true }) as string[])
      .filter((f) => f.endsWith('.js') && !f.includes('dompurify'))
      .flatMap((f) => [...readFileSync(path.join(monaco, f), 'utf8').matchAll(/from\s*['"]([^'"]*dompurify[^'"]*)['"]/g)].map((m) => m[1]!));
    // Après une mise à jour de Monaco, un autre chemin livrerait de nouveau sa copie.
    expect(imports.length).toBeGreaterThan(0);
    const { alias } = config.resolve as { alias: { find: RegExp; replacement: string }[] };
    for (const specifier of imports) expect(alias.some((a) => a.find.test(specifier)), specifier).toBe(true);
  });
});
