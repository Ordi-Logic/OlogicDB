import { expect, test } from '@playwright/test';
import { MongoClient } from 'mongodb';

// Nécessite les bases de test (npm run test:db:up). S'exécute après 01-parcours.spec.ts, qui installe l'application.
test.skip(!process.env.OLOGICDB_IT, 'base MongoDB de test requise');

test('documents MongoDB et grande page virtualisée', async ({ page }) => {
  const client = new MongoClient('mongodb://root:Test_pass_123@127.0.0.1:57017/');
  const db = client.db('e2e');
  await db.dropDatabase();
  await db.collection('events').insertMany(Array.from({ length: 600 }, (_, i) => ({ n: i, label: `event ${i}` })));

  await page.goto('/');
  await page.getByLabel(/^(Username|Identifiant)$/).fill('admin');
  await page.getByLabel(/^(Password|Mot de passe)$/).fill('mot-de-passe-long');
  await page.getByRole('button', { name: /^(Sign in|Se connecter)$/ }).click();
  await expect(page.getByRole('heading', { name: 'Welcome, admin' })).toBeVisible();

  await page.getByRole('button', { name: 'Connections', exact: true }).click();
  await page.getByRole('button', { name: 'New connection' }).click();
  await page.getByLabel('Name').fill('Mongo');
  await page.getByLabel('Engine').selectOption('mongodb');
  await page.getByLabel('Port').fill('57017');
  await page.getByLabel('User', { exact: true }).fill('root');
  await page.getByLabel('Password', { exact: true }).fill('Test_pass_123');
  await page.getByRole('button', { name: 'Save' }).click();

  const aside = page.locator('aside');
  await aside.getByRole('button', { name: 'Mongo', exact: true }).click();
  await aside.getByRole('button', { name: 'e2e', exact: true }).click();
  await aside.getByRole('button', { name: 'events', exact: true }).click();

  await page.getByLabel('Rows per page').selectOption('500');
  await expect(page.getByText('1–500')).toBeVisible();
  const rows = page.locator('.grid tbody tr:has(td)');
  expect(await rows.count()).toBeLessThan(100);
  await page.locator('.grid').evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
  await expect(page.getByRole('cell', { name: 'event 499' })).toBeVisible();

  await page.getByRole('button', { name: '+ Filter' }).click();
  await page.getByLabel('Column').selectOption('n');
  await page.getByLabel('Value', { exact: true }).fill('42');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(rows).toHaveCount(1);

  await page.getByRole('button', { name: 'Edit 1' }).click();
  const editor = page.getByRole('dialog').getByLabel('Document');
  await editor.fill((await editor.inputValue()).replace('event 42', 'renamed'));
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('cell', { name: 'renamed' })).toBeVisible();
  expect(await db.collection('events').findOne({ n: 42 })).toMatchObject({ label: 'renamed' });

  await page.getByRole('button', { name: 'Add document' }).click();
  await editor.fill('{"n": 42, "label": "second"}');
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(rows).toHaveCount(2);
  await client.close();
});
