import { expect, test } from '@playwright/test';
import { Long, MongoClient } from 'mongodb';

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

test('arbre MongoDB : vues, GridFS, filtre, mémorisation et onglets', async ({ page }) => {
  const client = new MongoClient('mongodb://root:Test_pass_123@127.0.0.1:57017/');
  const db = client.db('e2e_arbre');
  await db.dropDatabase();
  await db.collection('clients').insertOne({ nom: 'Ana', solde: Long.fromString('9007199254740993') });
  await db.command({ create: 'clients_actifs', viewOn: 'clients', pipeline: [] });
  await db.command({ create: 'clients_actifs_qc', viewOn: 'clients_actifs', pipeline: [] });
  await db.createCollection('journal', { capped: true, size: 4096 });
  await db.collection('photos.files').insertOne({});
  await db.collection('photos.chunks').insertOne({});
  await client.db('e2e_autre').collection('divers').insertOne({});

  const signIn = async () => {
    await page.getByLabel(/^(Username|Identifiant)$/).fill('admin');
    await page.getByLabel(/^(Password|Mot de passe)$/).fill('mot-de-passe-long');
    await page.getByRole('button', { name: /^(Sign in|Se connecter)$/ }).click();
    await expect(page.getByRole('heading', { name: 'Welcome, admin' })).toBeVisible();
  };
  await page.goto('/');
  await signIn();

  const aside = page.locator('aside');
  const item = (name: string) => aside.getByRole('button', { name, exact: true });
  await item('Mongo').click();
  // Le chevron déplie, sans ouvrir d'onglet.
  await aside.getByRole('button', { name: 'Expand e2e_arbre', exact: true }).click();
  await expect(item('clients')).toBeVisible();
  await expect(item('clients_actifs')).toBeHidden();
  await expect(item('journal')).toBeVisible();
  await expect(aside.getByText('capped')).toBeVisible();
  await expect(item('photos')).toBeVisible();
  await expect(item('photos.files')).toBeHidden();
  await expect(item('system.views')).toBeHidden();

  // Le filtre déplie les parents d'une vue imbriquée et masque les bases sans correspondance.
  await aside.getByLabel('Filter Mongo').fill('actifs_qc');
  await expect(item('clients_actifs_qc')).toBeVisible();
  await expect(item('journal')).toBeHidden();
  await expect(item('e2e_autre')).toBeHidden();

  // Ouverte depuis le filtre, la vue reste visible une fois le filtre effacé.
  await item('clients_actifs_qc').click();
  await aside.getByLabel('Filter Mongo').fill('');
  await expect(item('clients_actifs_qc')).toBeVisible();
  await expect(page.getByRole('cell', { name: '9007199254740993' })).toBeVisible();

  // Onglets de deux bases : le nom de la base apparaît ; le clic du milieu ferme.
  await aside.getByRole('button', { name: 'Expand e2e_autre', exact: true }).click();
  await item('divers').click();
  const tab = page.getByRole('button', { name: 'clients_actifs_qc · e2e_arbre', exact: true });
  await tab.click({ button: 'middle' });
  await expect(tab).toBeHidden();
  await expect(page.getByRole('button', { name: 'divers', exact: true }).last()).toBeVisible();

  // Le dépliage est mémorisé d'une session à l'autre.
  await page.screenshot({ path: 'test-results/arbre-mongodb.png' });
  await page.getByLabel('Theme').selectOption('dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await item('e2e_arbre').scrollIntoViewIfNeeded();
  await aside.locator('.explorer').evaluate((el) => el.scrollTo({ top: 0 }));
  await page.setViewportSize({ width: 1280, height: 1100 });
  await page.screenshot({ path: 'test-results/arbre-mongodb-sombre.png' });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByLabel('Theme').selectOption('system');
  await page.reload();
  await expect(item('clients')).toBeVisible();
  await expect(item('e2e_arbre')).toBeVisible();

  await page.getByRole('button', { name: 'Collapse panel' }).click();
  await expect(item('clients')).toBeHidden();
  await page.getByRole('button', { name: 'Expand panel' }).click();
  await expect(item('clients')).toBeVisible();

  await db.dropDatabase();
  await client.db('e2e_autre').dropDatabase();
  await client.close();
});
