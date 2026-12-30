import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron, expect, test } from '@playwright/test';
import Database from 'better-sqlite3';

// Porte sur l'application empaquetée (`npm run desktop:pack`). Sans écran : `xvfb-run -a npm run test:desktop`.
const release = fileURLToPath(new URL('../dist/release', import.meta.url));
const executable = process.env.OLOGICDB_DESKTOP_APP ?? {
  linux: path.join(release, 'linux-unpacked/ologicdb'),
  win32: path.join(release, 'win-unpacked/ologicdb.exe'),
  darwin: path.join(release, `mac${process.arch === 'arm64' ? '-arm64' : ''}/OlogicDB.app/Contents/MacOS/ologicdb`),
}[process.platform as 'linux'];

test('application de bureau : installation, connexion SQLite, requêtes, redémarrage', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'ologicdb-desktop-'));
  const file = path.join(home, 'boutique.db');
  const db = new Database(file);
  db.exec("create table client (id integer primary key, email text); insert into client values (1, 'ada@example.org')");
  db.close();

  const launch = () =>
    _electron.launch({
      executablePath: executable,
      // Le bac à sable de Chromium refuse de démarrer sous le compte root des conteneurs.
      args: [`--user-data-dir=${path.join(home, 'profil')}`, '--lang=en-US', ...(process.getuid?.() === 0 ? ['--no-sandbox'] : [])],
      env: { ...(process.env as Record<string, string>), HOME: home, USERPROFILE: home, OLOGICDB_DESKTOP_PORT: '3398', OLOGICDB_LICENSING: 'off' },
    });

  let app = await launch();
  let page = await app.firstWindow();
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));

  // Le jeton d'installation n'est pas demandé.
  await expect(page.getByRole('button', { name: /^(Install|Installer)$/ })).toBeVisible();
  await expect(page.getByLabel(/token|Jeton/i)).toHaveCount(0);
  await page.getByLabel(/^(Username|Identifiant)/).fill('admin');
  await page.getByLabel(/^(Password|Mot de passe)/).fill('mot-de-passe-long');
  await page.getByRole('button', { name: /^(Install|Installer)$/ }).click();

  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('button', { name: /^(Connections|Connexions)$/ }).click();
  await page.getByRole('button', { name: /^(New connection|Nouvelle connexion)$/ }).click();
  await page.getByLabel(/^(Name|Nom)/).fill('Boutique');
  await page.getByLabel(/^(Engine|Moteur)/).selectOption('sqlite');
  await page.getByLabel(/^(SQLite file|Fichier SQLite)/).fill(file);
  await page.getByRole('button', { name: /^(Save|Enregistrer)$/ }).click();

  await page.getByRole('button', { name: /^(Explorer|Explorateur)$/ }).click();
  const aside = page.locator('aside');
  await aside.getByRole('button', { name: 'Boutique', exact: true }).click();
  await aside.getByRole('button', { name: /(Query|Requête) main/ }).click();
  await page.locator('.code-editor .view-lines').click();
  await page.keyboard.insertText('select email from client');
  await page.getByRole('button', { name: /^(Run|Exécuter)$/ }).click();
  // La requête s'exécute dans un processus jetable, lancé avec l'exécutable de l'application.
  await expect(page.getByRole('cell', { name: 'ada@example.org' })).toBeVisible();
  expect(app.windows()).toHaveLength(1);

  await page.getByRole('button', { name: /^(Save|Enregistrer)$/ }).click();
  await page.getByLabel(/^(Query name|Nom de la requête)/).fill('Courriels');
  await page.getByRole('dialog').getByRole('button', { name: /^(Save|Enregistrer)$/ }).click();
  await expect(page.getByText(/(Saved queries|Requêtes enregistrées) \(1\)/)).toBeVisible();

  // La page n'a aucun accès à Node.
  expect(await page.evaluate(() => [typeof (globalThis as { require?: unknown }).require, typeof (globalThis as { process?: unknown }).process])).toEqual(['undefined', 'undefined']);
  expect(new URL(page.url()).origin).toBe('http://127.0.0.1:3398');
  await app.close();

  // La configuration reste dans le profil, clé maître lisible par son seul propriétaire.
  app = await launch();
  page = await app.firstWindow();
  await expect(page.getByRole('heading', { name: 'admin' }).or(page.getByRole('button', { name: /^(Sign in|Se connecter)$/ }))).toBeVisible();
  if (process.platform !== 'win32') {
    const userData = await app.evaluate(({ app: electron }) => electron.getPath('userData'));
    expect(statSync(path.join(userData, 'data/secret.key')).mode & 0o077).toBe(0);
  }
  await app.close();
  expect(problems).toEqual([]);
  rmSync(home, { recursive: true, force: true });
});
