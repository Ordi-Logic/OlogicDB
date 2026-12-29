// Assemble l'application de bureau dans dist/app : code regroupé, interface, et les deux modules natifs.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const out = path.join(here, 'dist/app');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

/**
 * Modules copiés tels quels : les binaires précompilés d'argon2 et better-sqlite3 conviennent à Electron
 * (Node-API), et oracledb charge ses fichiers par des chemins que le regroupement casserait.
 */
const NATIVE = ['argon2', 'better-sqlite3', 'oracledb'];
/** Compléments facultatifs des pilotes, non installés. */
const OPTIONAL = [
  'pg-native', 'kerberos', 'snappy', 'aws4', 'socks', 'gcp-metadata', 'mongodb-client-encryption',
  '@mongodb-js/zstd', '@aws-sdk/credential-providers',
];

await build({
  entryPoints: { main: path.join(here, 'src/main.ts'), server: path.join(here, 'src/server.ts') },
  outdir: out,
  bundle: true,
  platform: 'node',
  format: 'esm',
  external: ['electron', ...NATIVE, ...OPTIONAL],
  // Les dépendances CommonJS regroupées appellent require().
  banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
  alias: {
    '@ologicdb/shared': path.join(root, 'packages/shared/src/index.ts'),
    '@ologicdb/shared/model': path.join(root, 'packages/shared/src/model.ts'),
    '@ologicdb/drivers': path.join(root, 'packages/drivers/src/index.ts'),
  },
  logLevel: 'warning',
});

cpSync(path.join(root, 'apps/web/dist'), path.join(out, 'web'), { recursive: true });
cpSync(path.join(here, 'resources/icon.png'), path.join(out, 'icon.png'));

const require = createRequire(path.join(root, 'package.json'));
const manifest = (name) => {
  const dir = require.resolve.paths(name).map((p) => path.join(p, name)).find((p) => existsSync(path.join(p, 'package.json')));
  if (!dir) throw new Error(`module absent: ${name}`);
  return { dir, ...JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) };
};
const queue = [...NATIVE];
// Déclarés comme dépendances mais utiles à la seule compilation.
const copied = new Set(['cross-env', 'node-addon-api']);
while (queue.length) {
  const name = queue.shift();
  if (copied.has(name)) continue;
  copied.add(name);
  const { dir, dependencies = {} } = manifest(name);
  cpSync(dir, path.join(out, 'node_modules', name), {
    recursive: true,
    // Sources de compilation inutiles à l'exécution.
    filter: (file) => !['deps', 'src', 'build', 'node_modules'].includes(path.relative(dir, file).split(path.sep)[0]),
  });
  queue.push(...Object.keys(dependencies));
}

const { version } = manifest('@ologicdb/desktop');
writeFileSync(
  path.join(out, 'package.json'),
  JSON.stringify(
    {
      name: 'ologicdb', productName: 'OlogicDB', version, type: 'module', main: 'main.js',
      description: 'Gestion de bases de données', author: 'OlogicDB', desktopName: 'ologicdb.desktop',
      dependencies: Object.fromEntries(NATIVE.map((name) => [name, manifest(name).version])),
    },
    null,
    2,
  ),
);
