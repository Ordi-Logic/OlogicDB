import { writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

// S'exécute après 01-parcours.spec.ts, qui installe l'application et crée la connexion « Boutique ».
test('administration : table, colonnes, index, vue, import et journal', async ({ page }) => {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && // 400 : l'import volontairement fautif plus bas.
    !/ (400|401|422) /.test(m.text()) && problems.push(m.text()));

  await page.goto('/');
  await page.getByLabel(/^(Username|Identifiant)$/).fill('admin');
  await page.getByLabel(/^(Password|Mot de passe)$/).fill('mot-de-passe-long');
  await page.getByRole('button', { name: /^(Sign in|Se connecter)$/ }).click();
  await expect(page.getByRole('heading', { name: 'Welcome, admin' })).toBeVisible();

  const aside = page.locator('aside');
  const dialog = page.getByRole('dialog');
  const preview = () => dialog.getByRole('button', { name: 'Preview' }).click();
  const execute = async () => {
    await dialog.getByRole('button', { name: 'Execute' }).click();
    await expect(dialog).toBeHidden();
  };

  await aside.getByRole('button', { name: 'Boutique', exact: true }).click();
  await aside.getByRole('button', { name: 'Administration main' }).click();
  // SQLite n'a ni bases à créer ni comptes.
  await expect(page.getByRole('button', { name: 'New account' })).toHaveCount(0);

  await page.getByRole('button', { name: 'New table' }).click();
  await dialog.getByLabel('Table name').fill('stock');
  await dialog.getByRole('button', { name: '+ Column' }).click();
  await dialog.getByLabel('Column name').nth(1).fill('label');
  await dialog.getByLabel('Type').nth(1).fill('text');
  await preview();
  await expect(dialog.locator('pre')).toContainText('create table "stock"');
  await execute();
  await expect(page.getByText('Operation completed.')).toBeVisible();

  await aside.getByRole('button', { name: 'main', exact: true }).click();
  await aside.getByRole('button', { name: 'stock', exact: true }).click();
  await page.getByRole('tab', { name: 'Structure' }).click();

  await page.getByRole('button', { name: 'Add a column' }).click();
  await dialog.getByLabel('Column name').fill('qty');
  await dialog.getByLabel('Type').fill('integer');
  await dialog.getByLabel('Default value').selectOption('value');
  await dialog.getByRole('textbox', { name: 'Value' }).fill('5');
  await preview();
  await execute();
  await expect(page.getByRole('cell', { name: 'qty', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Create an index' }).click();
  await dialog.getByLabel('Index name').fill('ix_stock_label');
  await dialog.getByLabel('Column name').fill('label');
  await dialog.getByLabel('Unique').check();
  await preview();
  await execute();
  await expect(page.getByRole('cell', { name: 'ix_stock_label', exact: true })).toBeVisible();

  // Import CSV depuis la grille ; une erreur n'écrit rien.
  await page.getByRole('tab', { name: 'Data', exact: true }).click();
  const file = 'test-results/stock.csv';
  const importFile = async (content: string) => {
    writeFileSync(file, content);
    await page.getByRole('button', { name: 'Import', exact: true }).click();
    await dialog.getByLabel('CSV or JSON file').setInputFiles(file);
    await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  };
  await importFile('label,qty\nvis,1\nvis,2\n');
  await expect(dialog.getByRole('alert')).toContainText('Import failed');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('cell', { name: 'vis' })).toHaveCount(0);
  await importFile('label,qty\nvis,1\nclou,2\n');
  await expect(dialog.getByRole('status')).toHaveText('2 row(s) imported.');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('cell', { name: 'clou' })).toBeVisible();

  // Une action destructrice demande de retaper le nom.
  await page.getByRole('tab', { name: 'Structure' }).click();
  await page.getByRole('button', { name: 'Drop column qty' }).or(page.getByRole('button', { name: 'Drop qty' })).click();
  await expect(dialog.locator('pre')).toContainText('drop column "qty"');
  await expect(dialog.getByRole('button', { name: 'Execute' })).toBeDisabled();
  await dialog.getByLabel('To confirm, type: qty').fill('qty');
  await execute();
  await expect(page.getByRole('cell', { name: 'qty', exact: true })).toHaveCount(0);

  await page.getByRole('button', { name: 'Administration · main', exact: true }).click();
  await page.getByRole('button', { name: 'New view' }).click();
  await dialog.getByLabel('View name').fill('stock_vue');
  await dialog.getByLabel('SELECT query of the view').fill('select label from stock');
  await preview();
  await execute();
  await aside.getByRole('button', { name: 'stock_vue', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'clou' })).toBeVisible();

  // Supprimer la table ferme son onglet.
  await page.getByRole('button', { name: 'stock', exact: true }).first().click();
  await page.getByRole('tab', { name: 'Structure' }).filter({ visible: true }).click();
  await page.getByRole('button', { name: 'Drop', exact: true }).filter({ visible: true }).last().click();
  await dialog.getByLabel('To confirm, type: stock').fill('stock');
  await execute();
  await expect(page.getByRole('button', { name: 'Close stock', exact: true })).toHaveCount(0);
  await expect(aside.getByRole('button', { name: 'stock', exact: true })).toHaveCount(0);

  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('button', { name: 'Audit log', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'drop table "stock"' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'csv, 2' })).toBeVisible();

  expect(problems).toEqual([]);
});
