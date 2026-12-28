import { mkdirSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import Database from 'better-sqlite3';

test('installation, connexion, exploration, langue et thème', async ({ page }) => {
  mkdirSync('test-results/e2e-data/sqlite', { recursive: true });
  const db = new Database('test-results/e2e-data/sqlite/boutique.db');
  db.exec(`create table client (id integer primary key, email text not null unique);
           create table facture (id integer primary key, client_id integer not null references client(id), montant real default 0);
           create index ix_facture_client on facture(client_id);`);
  db.close();

  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !m.text().includes('401') && problems.push(m.text()));

  await page.goto('/');
  await page.getByLabel("Jeton d'installation").fill('jeton-e2e');
  await page.getByLabel('Identifiant').fill('admin');
  await page.getByLabel('Mot de passe').fill('mot-de-passe-long');
  await page.getByRole('button', { name: 'Installer' }).click();

  await page.getByRole('button', { name: 'Connexions', exact: true }).click();
  await page.getByRole('button', { name: 'Nouvelle connexion' }).click();
  await page.getByLabel('Nom').fill('Boutique');
  await page.getByLabel('Moteur').selectOption('sqlite');
  await page.getByLabel('Fichier SQLite').fill('boutique.db');
  await page.getByRole('button', { name: 'Tester' }).click();
  await expect(page.getByText(/Connexion réussie/)).toBeVisible();
  await page.getByRole('button', { name: 'Enregistrer' }).click();

  // La barre d'exploration est à droite de la zone de travail.
  const aside = page.locator('aside');
  expect((await aside.boundingBox())!.x).toBeGreaterThan((await page.locator('main').boundingBox())!.x);

  await aside.getByRole('button', { name: 'Boutique', exact: true }).click();
  await aside.getByRole('button', { name: 'main', exact: true }).click();
  await aside.getByRole('button', { name: 'facture', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'facture' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'ix_facture_client' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'client (id)' })).toBeVisible();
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
  await page.getByRole('button', { name: 'Users', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  expect(problems).toEqual([]);
});
