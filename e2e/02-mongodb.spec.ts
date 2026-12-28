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
  await page.getByLabel('Field', { exact: true }).fill('n');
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
  await expect(page.getByRole('cell', { name: /9007199254740993/ })).toBeVisible();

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

test('écrans MongoDB : bases, collections, affichages, filtre JSON et infos', async ({ page }) => {
  const client = new MongoClient('mongodb://root:Test_pass_123@127.0.0.1:57017/');
  const db = client.db('e2e_ecrans');
  await db.dropDatabase();
  await db.collection('produits').insertMany(
    Array.from({ length: 45 }, (_, i) => ({ n: i, nom: `produit ${i}`, lieu: { ville: i % 2 ? 'Lyon' : 'Paris' }, cree: new Date('2026-01-01') })),
  );
  await db.command({ create: 'pairs', viewOn: 'produits', pipeline: [{ $match: { n: { $mod: [2, 0] } } }] });
  await db.collection('photos.files').insertOne({});
  await db.collection('photos.chunks').insertOne({});

  await page.goto('/');
  await page.getByLabel(/^(Username|Identifiant)$/).fill('admin');
  await page.getByLabel(/^(Password|Mot de passe)$/).fill('mot-de-passe-long');
  await page.getByRole('button', { name: /^(Sign in|Se connecter)$/ }).click();
  await expect(page.getByRole('heading', { name: 'Welcome, admin' })).toBeVisible();

  const aside = page.locator('aside');
  const main = page.locator('main');
  const button = (name: string) => main.getByRole('button', { name, exact: true }).filter({ visible: true });

  // Le nom de la connexion ouvre la liste des bases, celui d'une base ses collections.
  await aside.getByRole('button', { name: 'Mongo', exact: true }).click();
  await expect(main.getByRole('row', { name: /^admin system/ })).toBeVisible();
  await expect(main.getByRole('button', { name: 'Drop database admin' })).toHaveCount(0);
  await button('e2e_ecrans').click();
  await expect(main.getByRole('row', { name: /^photos GridFS bucket 1/ })).toBeVisible();
  await expect(main.getByRole('row', { name: /^produits Collection 45/ })).toBeVisible();
  await expect(main.getByRole('row', { name: /^Total 3/ })).toBeVisible();
  await page.screenshot({ path: 'test-results/mongodb-collections.png' });
  await button('produits').click();

  await expect(page.getByText('45 in total')).toBeVisible();
  await page.getByLabel('Rows per page').selectOption('20');
  await expect(page.getByText('1–20')).toBeVisible();
  await page.getByRole('button', { name: 'Next page' }).click();
  await expect(page.getByText('21–40')).toBeVisible();
  await expect(main.getByRole('cell', { name: 'produit 20', exact: true })).toBeVisible();

  // Tri sur deux colonnes, et colonnes à plat.
  await page.getByLabel('Flatten').check();
  await button('lieu.ville').click();
  await button('n').click({ modifiers: ['Shift'] });
  await button('n ▲2').click({ modifiers: ['Shift'] });
  await expect(main.locator('.grid tbody tr:has(td)').first()).toContainText('produit 43');

  // Filtre visuel vers JSON, puis un filtre trop complexe reste en JSON.
  await page.getByRole('button', { name: '+ Filter' }).click();
  await page.getByLabel('Field', { exact: true }).fill('lieu.ville');
  await page.getByLabel('Value', { exact: true }).fill('Lyon');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(page.getByText('22 in total')).toBeVisible();
  await page.getByRole('button', { name: 'JSON', exact: true }).click();
  const editor = main.locator('.filter-editor');
  await expect(editor).toContainText('"lieu.ville": "Lyon"');
  await editor.locator('.view-lines').click();
  await page.keyboard.press('Control+A');
  await page.keyboard.insertText('{"n": {"$mod": [10, 0]}}');
  // L'éditeur ferme de lui-même guillemets et accolades : on retire ce qui reste après la saisie.
  await page.keyboard.press('Control+Shift+End');
  await page.keyboard.press('Delete');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(page.getByText('5 in total')).toBeVisible();
  await page.getByRole('button', { name: 'Visual' }).click();
  await expect(page.getByText('Filter too complex')).toBeVisible();

  await button('Tree').click();
  await expect(main.locator('.document-card')).toHaveCount(5);
  await button('JSON documents').click();
  await expect(main.locator('.document-card pre').first()).toContainText('"$date"');
  await page.screenshot({ path: 'test-results/mongodb-documents.png' });

  // Infos puis retour : filtre et affichage conservés.
  await button('Info').click();
  await expect(main.getByText('Danger zone')).toBeVisible();
  await expect(main.locator('.facts')).toContainText('45');
  await page.screenshot({ path: 'test-results/mongodb-infos.png' });
  await button('Documents').click();
  await expect(page.getByText('5 in total')).toBeVisible();

  // Une vue : lecture seule, source et pipeline.
  await aside.getByRole('button', { name: 'Expand Views [1]', exact: true }).click();
  await aside.getByRole('button', { name: 'pairs', exact: true }).click();
  await expect(main.getByText('23 in total').filter({ visible: true })).toBeVisible();
  await expect(button('Add document')).toHaveCount(0);
  await button('Info').click();
  await expect(main.locator('.info:visible .view-lines')).toContainText('$mod');
  await expect(button('Rename')).toHaveCount(0);

  await db.dropDatabase();
  await client.close();
});

test('écriture MongoDB : documents, sélection, index, agrégation et vues', async ({ page }) => {
  const client = new MongoClient('mongodb://root:Test_pass_123@127.0.0.1:57017/');
  const db = client.db('e2e_ecriture');
  await db.dropDatabase();
  await db.collection<{ _id: string; [k: string]: unknown }>('taches').insertMany([
    { _id: 't1', titre: 'un', etat: 'ouvert' },
    { _id: 't2', titre: 'deux', etat: 'ouvert' },
    { _id: 't3', titre: 'trois', etat: 'clos' },
  ]);
  page.on('dialog', (dialog) => void dialog.accept());

  await page.goto('/');
  await page.getByLabel(/^(Username|Identifiant)$/).fill('admin');
  await page.getByLabel(/^(Password|Mot de passe)$/).fill('mot-de-passe-long');
  await page.getByRole('button', { name: /^(Sign in|Se connecter)$/ }).click();
  await expect(page.getByRole('heading', { name: 'Welcome, admin' })).toBeVisible();

  const aside = page.locator('aside');
  const main = page.locator('main');
  const dialog = page.getByRole('dialog');
  const button = (name: string) => main.getByRole('button', { name, exact: true }).filter({ visible: true });
  const cell = (name: string) => main.getByRole('cell', { name, exact: true }).filter({ visible: true });
  const stored = (id: string) => db.collection<{ _id: string }>('taches').findOne({ _id: id });

  await aside.getByRole('button', { name: 'Mongo', exact: true }).click();
  await button('e2e_ecriture').click();
  await button('taches').click();

  // Dupliquer, puis changer d'_id.
  await page.getByRole('button', { name: 'Duplicate 1' }).click();
  await expect(dialog.getByLabel('Document')).toHaveValue(/"titre": "un"/);
  await dialog.getByLabel('Document').fill('{"_id": "t4", "titre": "quatre", "etat": "ouvert"}');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(cell('quatre')).toBeVisible();
  await page.getByRole('button', { name: 'Edit 4' }).click();
  await dialog.getByLabel('Document').fill('{"_id": "t9", "titre": "quatre", "etat": "ouvert"}');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(cell('t9')).toBeVisible();
  expect(await stored('t4')).toBeNull();

  // Clic droit sur un champ.
  await cell('deux').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit field' }).click();
  await dialog.getByLabel('New value').fill('"seconde"');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(cell('seconde')).toBeVisible();
  await cell('seconde').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Remove field' }).click();
  await expect(cell('seconde')).toHaveCount(0);

  // Sélection multiple.
  await page.getByLabel('Select 1', { exact: true }).check();
  await page.getByLabel('Select 2', { exact: true }).check();
  await button('Edit selection').click();
  await dialog.getByLabel('Field', { exact: true }).fill('etat');
  await dialog.getByLabel('New value').fill('"archive"');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(cell('archive')).toHaveCount(2);
  await page.getByLabel('Select 1', { exact: true }).check();
  await button('Delete selection').click();
  await expect(cell('t1')).toHaveCount(0);
  expect(await db.collection('taches').countDocuments()).toBe(3);

  // Index.
  await button('Indexes').click();
  await button('Create an index').click();
  await dialog.getByLabel('Field', { exact: true }).fill('titre');
  await dialog.getByLabel('Unique').check();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(cell('titre_1')).toBeVisible();
  await expect(main.getByRole('button', { name: 'Delete _id_' })).toHaveCount(0);

  // Agrégation et favori.
  await button('Aggregation').click();
  const editor = main.locator('.aggregate:visible .code-editor');
  await editor.locator('.view-lines').click();
  await page.keyboard.press('Control+A');
  await page.keyboard.insertText('[{"$group": {"_id": "$etat", "n": {"$sum": 1}}}]');
  await page.keyboard.press('Control+Shift+End');
  await page.keyboard.press('Delete');
  await button('Run').click();
  await expect(main.getByText(/^3 results/)).toBeVisible();
  await page.getByLabel('Favorite name').fill('Par état');
  await button('Add to favorites').click();
  await expect(main.getByText('Favorites (1)')).toBeVisible();
  await page.screenshot({ path: 'test-results/mongodb-agregation.png' });

  // Nouvelle vue depuis la base, puis modification de son pipeline.
  await button('e2e_ecriture').first().click();
  await button('New view').click();
  await dialog.getByLabel('View name').fill('ouvertes');
  await dialog.getByLabel('Aggregation pipeline (JSON)').fill('[{"$match": {"etat": "clos"}}]');
  await dialog.getByRole('button', { name: 'Preview' }).click();
  await dialog.getByRole('button', { name: 'Execute' }).click();
  await button('ouvertes').click();
  await expect(cell('t3')).toBeVisible();
  await button('Info').click();
  const pipeline = main.locator('.info:visible .code-editor');
  await pipeline.locator('.view-lines').click();
  await page.keyboard.press('Control+A');
  await page.keyboard.insertText('[{"$match": {"etat": "archive"}}]');
  await page.keyboard.press('Control+Shift+End');
  await page.keyboard.press('Delete');
  await button('Save').click();
  await expect(main.getByText('Saved', { exact: true })).toBeVisible();
  await button('Documents').click();
  await expect(main.getByText('1 in total').filter({ visible: true })).toBeVisible();
  await expect(cell('t2')).toBeVisible();

  await db.dropDatabase();
  await client.close();
});

