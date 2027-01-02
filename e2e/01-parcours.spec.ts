import { mkdirSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import Database from 'better-sqlite3';
import { testLicense } from '../test/license';

test('installation, connexion, exploration, langue et thème', async ({ page }) => {
  mkdirSync('test-results/e2e-data/sqlite', { recursive: true });
  const db = new Database('test-results/e2e-data/sqlite/boutique.db');
  db.exec(`create table client (id integer primary key, email text not null unique);
           create table facture (id integer primary key, client_id integer not null references client(id), montant real default 0);
           create index ix_facture_client on facture(client_id);
           insert into client values (1, 'ada@example.org');
           with recursive n(i) as (select 1 union all select i + 1 from n where i < 120)
             insert into facture select i, 1, i * 10 from n;`);
  db.close();

  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !/ (401|422) /.test(m.text()) && problems.push(m.text()));

  await page.goto('/');
  await page.getByLabel("Jeton d'installation").fill('jeton-e2e');
  await page.getByLabel('Identifiant').fill('admin');
  await page.getByLabel('Mot de passe').fill('mot-de-passe-long');
  await page.getByRole('button', { name: 'Installer' }).click();

  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('button', { name: 'Connexions', exact: true }).click();
  await page.getByRole('button', { name: 'Nouvelle connexion' }).click();
  await page.getByLabel('Nom').fill('Boutique');
  await page.getByLabel('Moteur').selectOption('sqlite');
  await page.getByLabel('Fichier SQLite').fill('boutique.db');
  await page.getByRole('button', { name: 'Tester' }).click();
  await expect(page.getByText(/Connexion réussie/)).toBeVisible();
  await page.getByRole('button', { name: 'Enregistrer' }).click();

  await page.getByRole('button', { name: 'Explorateur', exact: true }).click();
  // La barre d'exploration est à gauche de la zone de travail.
  const aside = page.locator('aside');
  expect((await aside.boundingBox())!.x).toBeLessThan((await page.locator('main').boundingBox())!.x);

  // SQLite n'a pas de serveur : la connexion ouvre la page de sa base.
  await aside.getByRole('button', { name: 'Boutique', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'main' })).toBeVisible();
  await expect(page.locator('main').getByRole('button', { name: 'facture', exact: true })).toBeVisible();
  await aside.getByRole('button', { name: 'main', exact: true }).click();
  await aside.getByRole('button', { name: 'facture', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'facture' })).toBeVisible();

  // Grille : pagination, tri, filtre.
  const grid = page.locator('.grid');
  const bodyRows = grid.locator('tbody tr:has(td)');
  const firstId = bodyRows.first().locator('td').nth(1);
  await expect(page.getByText('1–50')).toBeVisible();
  await page.getByRole('button', { name: 'Page suivante' }).click();
  await expect(firstId).toHaveText('51');
  await grid.getByRole('button', { name: 'montant' }).click();
  await grid.getByRole('button', { name: /montant/ }).click();
  await expect(firstId).toHaveText('120');
  await page.getByRole('button', { name: 'Filtrer' }).click();
  await page.getByRole('button', { name: '+ Filtre' }).click();
  await page.getByLabel('Colonne').selectOption('montant');
  await page.getByLabel('Opérateur').selectOption('lte');
  await page.getByLabel('Valeur', { exact: true }).fill('30');
  await page.getByRole('button', { name: 'Appliquer les filtres' }).click();
  await expect(bodyRows).toHaveCount(3);
  await page.getByRole('button', { name: 'Compter' }).click();
  await expect(page.getByText('3 au total')).toBeVisible();

  // Ajout, modification, suppression.
  await page.getByRole('button', { name: 'Ajouter une ligne' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('client_id (INTEGER)').fill('999');
  await dialog.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(dialog.getByRole('alert')).toContainText('FOREIGN KEY');
  await dialog.getByLabel('client_id (INTEGER)').fill('1');
  await dialog.getByLabel('montant (REAL)').fill('5');
  await dialog.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(dialog).toBeHidden();
  await expect(bodyRows).toHaveCount(4);
  await page.getByRole('button', { name: 'Modifier 4' }).click();
  await dialog.getByLabel('montant (REAL)').fill('7.5');
  await dialog.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(grid.getByRole('cell', { name: '7.5' })).toBeVisible();
  page.once('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'Supprimer 4' }).click();
  await expect(bodyRows).toHaveCount(3);

  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Exporter en CSV' }).click();
  expect((await downloaded).suggestedFilename()).toBe('facture.csv');
  await page.screenshot({ path: 'test-results/donnees.png' });

  // Le filtre survit à un changement d'onglet.
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('button', { name: 'Journal' }).click();
  await expect(page.getByRole('cell', { name: 'Suppression' })).toBeVisible();
  await page.locator('.tabs').getByRole('button', { name: 'facture', exact: true }).click();
  await expect(bodyRows).toHaveCount(3);

  await page.getByRole('tab', { name: 'Structure', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'ix_facture_client', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'client (id)' })).toBeVisible();
  await page.getByRole('button', { name: 'Explorateur', exact: true }).click();
  await aside.getByRole('button', { name: 'Déplier facture' }).click();
  await aside.getByRole('button', { name: /^Déplier Colonnes/ }).click();
  await expect(aside.getByRole('button', { name: 'montant' })).toBeVisible();

  await page.getByLabel('Thème').selectOption('dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.screenshot({ path: 'test-results/sombre.png' });

  await page.getByLabel('Langue').selectOption('en');
  await page.getByLabel('Theme').selectOption('light');
  await expect(page.getByRole('heading', { name: 'Indexes' })).toBeVisible();
  await page.screenshot({ path: 'test-results/clair.png' });

  await page.reload();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await page.getByLabel('Username').fill('admin');
  await page.getByLabel('Password').fill('mot-de-passe-long');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Welcome, admin' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

  // Session supprimée côté serveur : retour à l'écran de connexion à la requête suivante.
  await page.context().clearCookies();
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('button', { name: 'Users', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  expect(problems).toEqual([]);
});

// Les parcours suivants utilisent les fonctions Pro : la licence des tests reste active.
test('licence : fonctions Pro verrouillées, puis activées par la clé', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel(/^(Username|Identifiant)$/).fill('admin');
  await page.getByLabel(/^(Password|Mot de passe)$/).fill('mot-de-passe-long');
  await page.getByRole('button', { name: /^(Sign in|Se connecter)$/ }).click();
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('button', { name: /^(Audit log|Journal)$/ }).click();
  await expect(page.locator('.pro-notice')).toBeVisible();
  await page.getByRole('button', { name: /^(License|Licence)$/ }).click();
  await page.getByLabel(/^(License key|Clé de licence)$/).fill(testLicense());
  await page.getByRole('button', { name: /^(Activate|Activer)$/ }).click();
  await expect(page.getByText('Pro', { exact: true })).toBeVisible();
  await page.screenshot({ path: 'test-results/licence.png', fullPage: true });
  await page.getByRole('button', { name: /^(Audit log|Journal)$/ }).click();
  await expect(page.locator('.pro-notice')).toHaveCount(0);
});

test('menu replié, connexion désactivée et zone de résultats redimensionnable', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel(/^(Username|Identifiant)$/).fill('admin');
  await page.getByLabel(/^(Password|Mot de passe)$/).fill('mot-de-passe-long');
  await page.getByRole('button', { name: /^(Sign in|Se connecter)$/ }).click();
  const aside = page.locator('aside');
  const connections = /^(Connections|Connexions)$/;

  // Replié, le panneau garde les icônes des pages.
  await page.getByRole('button', { name: /^(Collapse panel|Replier le panneau)$/ }).click();
  await aside.getByRole('button', { name: connections }).click();
  await expect(page.getByRole('cell', { name: 'Boutique', exact: true })).toBeVisible();
  await page.screenshot({ path: 'test-results/replie.png' });
  await aside.getByRole('button', { name: /^(Explorer|Explorateur)$/ }).click();
  const node = aside.getByRole('button', { name: 'Boutique', exact: true });
  await expect(node).toBeVisible();

  // Désactivée, la connexion quitte l'explorateur ; réactivée, elle revient.
  await page.getByRole('button', { name: /^(Disable|Désactiver)$/ }).click();
  await expect(node).toHaveCount(0);
  await page.getByRole('button', { name: /^(Enable|Activer)$/ }).click();
  await expect(node).toBeVisible();

  // Le séparateur agrandit le haut au détriment des résultats.
  await node.click();
  await page.locator('main').getByRole('button', { name: 'facture', exact: true }).click();
  const separator = page.getByRole('separator', { name: /^(Resize the result area|Redimensionner la zone de résultats)$/ });
  const top = async () => (await separator.boundingBox())!.y;
  await expect(page.locator('.grid')).toBeVisible();
  await page.locator('main').getByRole('button', { name: /^(Filter|Filtrer)/ }).filter({ visible: true }).click();
  const before = await top();
  await separator.press('ArrowDown');
  await separator.press('ArrowDown');
  expect(await top()).toBeGreaterThan(before + 30);
  const box = (await separator.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + 150);
  await page.mouse.up();
  expect(await top()).toBeGreaterThan(box.y + 100);
  await page.screenshot({ path: 'test-results/separateur.png' });
  await separator.dblclick();
  expect(await top()).toBeLessThan(before + 5);
});
