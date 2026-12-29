import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { Long, MongoClient } from 'mongodb';

// Nécessite les bases de test (npm run test:db:up). S'exécute après 01-parcours.spec.ts, qui installe l'application.
test.skip(!process.env.OLOGICDB_IT, 'base MongoDB de test requise');

/** Session ouverte par le premier test et reprise ensuite : les tentatives de connexion sont limitées. */
let session: Awaited<ReturnType<BrowserContext['cookies']>> = [];
async function resume(page: Page) {
  await page.context().addCookies(session);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Welcome, admin' })).toBeVisible();
}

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
  session = await page.context().cookies();

  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('button', { name: 'Connections', exact: true }).click();
  await page.getByRole('button', { name: 'New connection' }).click();
  await page.getByLabel('Name').fill('Mongo');
  await page.getByLabel('Engine').selectOption('mongodb');
  await page.getByLabel('Port').fill('57017');
  await page.getByLabel('User', { exact: true }).fill('root');
  await page.getByLabel('Password', { exact: true }).fill('Test_pass_123');
  await page.getByRole('button', { name: 'Save' }).click();

  await page.getByRole('button', { name: 'Explorer', exact: true }).click();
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

  await page.getByRole('button', { name: /^Filter/ }).click();
  await page.getByRole('button', { name: '+ Filter' }).click();
  await page.getByLabel('Field', { exact: true }).fill('n');
  await page.getByLabel('Value', { exact: true }).fill('42');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(rows).toHaveCount(1);

  await page.getByRole('button', { name: 'Edit 1', exact: true }).click();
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

  await resume(page);

  const aside = page.locator('aside');
  const main = page.locator('main');
  const button = (name: string) => main.getByRole('button', { name, exact: true }).filter({ visible: true });
  const onglet = (name: string) => main.getByRole('tab', { name, exact: true }).filter({ visible: true });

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
  await button('Flatten').click();
  await button('lieu.ville').click();
  await button('n').click({ modifiers: ['Shift'] });
  await button('n ▲2').click({ modifiers: ['Shift'] });
  await expect(main.locator('.grid tbody tr:has(td)').first()).toContainText('produit 43');

  // Filtre visuel vers JSON, puis un filtre trop complexe reste en JSON.
  await page.getByRole('button', { name: /^Filter/ }).click();
  await page.getByRole('button', { name: '+ Filter' }).click();
  await page.getByLabel('Field', { exact: true }).fill('lieu.ville');
  await page.getByLabel('Value', { exact: true }).fill('Lyon');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(page.getByText('22 in total')).toBeVisible();
  await page.getByRole('tab', { name: 'JSON', exact: true }).click();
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
  await page.getByRole('tab', { name: 'Visual' }).click();
  await expect(page.getByText('Filter too complex')).toBeVisible();

  await onglet('Tree').click();
  await expect(main.locator('.document-card')).toHaveCount(5);
  await onglet('JSON documents').click();
  await expect(main.locator('.document-card pre').first()).toContainText('"$date"');
  await page.screenshot({ path: 'test-results/mongodb-documents.png' });

  // Infos puis retour : filtre et affichage conservés.
  await onglet('Info').click();
  await expect(main.getByText('Danger zone')).toBeVisible();
  await expect(main.locator('.facts')).toContainText('45');
  await page.screenshot({ path: 'test-results/mongodb-infos.png' });
  await onglet('Documents').click();
  await expect(page.getByText('5 in total')).toBeVisible();

  // Une vue : lecture seule, source et pipeline.
  await aside.getByRole('button', { name: 'Expand Views [1]', exact: true }).click();
  await aside.getByRole('button', { name: 'pairs', exact: true }).click();
  await expect(main.getByText('23 in total').filter({ visible: true })).toBeVisible();
  await expect(button('Add document')).toHaveCount(0);
  await onglet('Info').click();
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

  await resume(page);

  const aside = page.locator('aside');
  const main = page.locator('main');
  const dialog = page.getByRole('dialog');
  const button = (name: string) => main.getByRole('button', { name, exact: true }).filter({ visible: true });
  const onglet = (name: string) => main.getByRole('tab', { name, exact: true }).filter({ visible: true });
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
  await onglet('Indexes').click();
  await button('Create an index').click();
  await dialog.getByLabel('Field', { exact: true }).fill('titre');
  await dialog.getByLabel('Unique').check();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(cell('titre_1')).toBeVisible();
  await expect(main.getByRole('button', { name: 'Delete _id_' })).toHaveCount(0);

  // Agrégation et favori.
  await onglet('Aggregation').click();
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
  await onglet('Info').click();
  const pipeline = main.locator('.info:visible .code-editor');
  await pipeline.locator('.view-lines').click();
  await page.keyboard.press('Control+A');
  await page.keyboard.insertText('[{"$match": {"etat": "archive"}}]');
  await page.keyboard.press('Control+Shift+End');
  await page.keyboard.press('Delete');
  await button('Save').click();
  await expect(main.getByText('Saved', { exact: true })).toBeVisible();
  await onglet('Documents').click();
  await expect(main.getByText('1 in total').filter({ visible: true })).toBeVisible();
  await expect(cell('t2')).toBeVisible();

  await db.dropDatabase();
  await client.close();
});


test('outils MongoDB sur les documents : formulaire, explain, lot, import et export', async ({ page }) => {
  const client = new MongoClient('mongodb://root:Test_pass_123@127.0.0.1:57017/');
  const db = client.db('e2e_outils');
  await db.dropDatabase();
  const stock = db.collection<{ _id: string; [k: string]: unknown }>('stock');
  await stock.insertMany(Array.from({ length: 30 }, (_, i) => ({ _id: `s${String(i).padStart(2, '0')}`, n: i, lot: i % 3 })));

  await resume(page);

  const main = page.locator('main');
  const dialog = page.getByRole('dialog');
  const button = (name: string) => main.getByRole('button', { name, exact: true }).filter({ visible: true });
  await page.locator('aside').getByRole('button', { name: 'Mongo', exact: true }).click();
  await button('e2e_outils').click();
  await button('stock').click();

  // Formulaire typé.
  await page.getByRole('button', { name: 'Edit 1', exact: true }).click();
  await dialog.getByRole('tab', { name: 'Form' }).click();
  await dialog.getByLabel('n', { exact: true }).fill('100');
  await dialog.getByLabel('Type lot').selectOption('long');
  await dialog.getByLabel('Field name').fill('nom');
  await dialog.getByRole('button', { name: 'Add field' }).click();
  await dialog.getByLabel('nom', { exact: true }).fill('premier');
  await page.screenshot({ path: 'test-results/mongodb-formulaire.png' });
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(main.getByRole('cell', { name: 'premier', exact: true })).toBeVisible();
  expect(await stock.countDocuments({ _id: 's00', n: 100, lot: { $type: 'long' } })).toBe(1);

  // Explain et index proposé.
  await page.getByRole('button', { name: /^Filter/ }).click();
  await page.getByRole('tab', { name: 'JSON', exact: true }).click();
  await main.locator('.filter-editor .view-lines').click();
  await page.keyboard.insertText('{"lot": 1}');
  await page.keyboard.press('Control+Shift+End');
  await page.keyboard.press('Delete');
  await button('Apply filters').click();
  await expect(main.getByText('10 in total')).toBeVisible();
  await button('Explain').click();
  await expect(dialog.getByText('Full collection scan (COLLSCAN)')).toBeVisible();
  await page.screenshot({ path: 'test-results/mongodb-explain.png' });
  await dialog.getByRole('button', { name: 'Create an index' }).click();
  await expect(dialog.getByText('Index used: lot_1')).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).last().click();

  // Modification puis suppression sur le filtre.
  await button('More actions').click();
  await page.getByRole('menuitem', { name: 'Bulk edit' }).click();
  await dialog.getByLabel('Field', { exact: true }).fill('vu');
  await dialog.getByLabel('New value').fill('true');
  await dialog.getByRole('button', { name: 'Preview' }).click();
  await expect(dialog.getByText('10 documents affected')).toBeVisible();
  await dialog.getByRole('button', { name: 'Execute' }).click();
  await expect(dialog.getByText('Done: 10 processed.')).toBeVisible();
  expect(await stock.countDocuments({ vu: true })).toBe(10);
  await dialog.getByRole('button', { name: 'Close' }).click();
  await button('More actions').click();
  await page.getByRole('menuitem', { name: 'Delete by filter' }).click();
  await expect(dialog.getByText('10 documents affected')).toBeVisible();
  await dialog.getByRole('button', { name: 'Execute' }).click();
  await expect(dialog.getByText('Done: 10 processed.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(main.getByText('0 in total')).toBeVisible();

  // Import NDJSON.
  await button('More actions').click();
  await page.getByRole('menuitem', { name: 'Import' }).click();
  await dialog.locator('input[type=file]').setInputFiles({ name: 'x.ndjson', mimeType: 'application/x-ndjson', buffer: Buffer.from('{"_id": "i1", "lot": 1}\n{"_id": "s02"}\n') });
  await expect(dialog.getByText('2 documents, NDJSON format')).toBeVisible();
  await dialog.getByLabel('Stop at the first error').uncheck();
  await dialog.getByRole('button', { name: 'Import' }).click();
  await expect(dialog.getByText('Inserted: 1. Rejected: 1.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(main.getByText('1 in total')).toBeVisible();

  const download = page.waitForEvent('download');
  await button('More actions').click();
  await page.getByRole('menuitem', { name: 'Export NDJSON' }).click();
  expect((await download).suggestedFilename()).toBe('stock.ndjson');

  await db.dropDatabase();
  await client.close();
});

test('agrégation visuelle et favoris de filtre', async ({ page }) => {
  const client = new MongoClient('mongodb://root:Test_pass_123@127.0.0.1:57017/');
  const db = client.db('e2e_visuel');
  await db.dropDatabase();
  await db.collection('ventes').insertMany([{ ville: 'Lyon', total: 5 }, { ville: 'Lyon', total: 7 }, { ville: 'Metz', total: 1 }]);
  await resume(page);

  const main = page.locator('main');
  const button = (name: string) => main.getByRole('button', { name, exact: true }).filter({ visible: true });
  const onglet = (name: string) => main.getByRole('tab', { name, exact: true }).filter({ visible: true });
  await page.locator('aside').getByRole('button', { name: 'Mongo', exact: true }).click();
  await button('e2e_visuel').click();
  await button('ventes').click();

  // Filtre appliqué, mis en favori puis rechargé.
  await main.getByRole('button', { name: /^Filter/ }).filter({ visible: true }).click();
  await button('+ Filter').click();
  await main.getByLabel('Field', { exact: true }).fill('ville');
  await main.getByLabel('Value', { exact: true }).fill('Metz');
  await button('Apply filters').click();
  await expect(main.getByText('1 in total')).toBeVisible();
  await main.getByLabel('Favorite name').fill('Messins');
  await button('Add to favorites').click();
  await button('Remove filter').click();
  await button('Apply filters').click();
  await expect(main.getByText('3 in total')).toBeVisible();
  await main.getByText('Favorites (1)').click();
  await button('Messins').click();
  await expect(main.getByText('1 in total')).toBeVisible();
  await expect(main.getByLabel('Value', { exact: true })).toHaveValue('Metz');

  // Étapes construites sans écrire de JSON.
  await onglet('Aggregation').click();
  const tab = main.locator('.aggregate:visible');
  await tab.getByRole('tab', { name: 'Visual', exact: true }).click();
  await tab.getByRole('button', { name: 'Delete 1' }).click();
  await tab.getByLabel('Stage', { exact: true }).selectOption('$group');
  await tab.getByRole('button', { name: 'Add stage' }).click();
  await tab.getByLabel('Group by (empty: everything)').fill('$ville');
  await tab.getByLabel('Stage', { exact: true }).selectOption('$sort');
  await tab.getByRole('button', { name: 'Add stage' }).click();
  await tab.getByRole('button', { name: '+ Line' }).last().click();
  await tab.getByLabel('Field', { exact: true }).fill('_id');
  await tab.getByRole('button', { name: 'Preview step 1' }).click();
  await expect(tab.getByText('Preview: 2 documents')).toBeVisible();
  await tab.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(tab.getByText(/^2 results/)).toBeVisible();
  await page.screenshot({ path: 'test-results/mongodb-constructeur.png' });
  await tab.getByRole('tab', { name: 'JSON', exact: true }).click();
  await expect(tab.locator('.view-lines')).toContainText('$group');

  await db.dropDatabase();
  await client.close();
});

test('schéma, validation, collection plafonnée et compactage', async ({ page }) => {
  const client = new MongoClient('mongodb://root:Test_pass_123@127.0.0.1:57017/');
  const db = client.db('e2e_schema');
  await db.dropDatabase();
  await db.collection('gens').insertMany([{ nom: 'Ana', ville: 'Lyon' }, { nom: 'Bo', ville: 'Lyon' }, { nom: 'Cy', ville: 'Metz', age: 3 }]);
  page.on('dialog', (dialog) => void dialog.accept());
  await resume(page);

  const main = page.locator('main');
  const dialog = page.getByRole('dialog');
  const button = (name: string) => main.getByRole('button', { name, exact: true }).filter({ visible: true });
  const onglet = (name: string) => main.getByRole('tab', { name, exact: true }).filter({ visible: true });
  await page.locator('aside').getByRole('button', { name: 'Mongo', exact: true }).click();
  await button('e2e_schema').click();
  await button('gens').click();

  await onglet('Schema').click();
  await expect(main.getByText('Sample of 3 documents')).toBeVisible();
  await button('Values ville').click();
  await page.screenshot({ path: 'test-results/mongodb-schema.png' });
  await button('"Metz"').click();
  await expect(main.getByText('1 in total')).toBeVisible();

  await onglet('Validation').click();
  await button('Propose from a sample').click();
  await expect(main.getByLabel('Field 1', { exact: true })).not.toHaveValue('');
  await button('+ Field').click();
  const count = await main.getByLabel(/^Field \d+$/).count();
  await main.getByLabel(`Field ${count}`, { exact: true }).fill('email');
  await main.getByLabel('Required').last().check();
  await button('Test on existing documents').click();
  await expect(main.getByText('3 documents do not comply')).toBeVisible();
  await page.screenshot({ path: 'test-results/mongodb-validation.png' });
  await button('Save').click();
  await expect(main.getByText('Saved', { exact: true })).toBeVisible();
  await expect(db.collection('gens').insertOne({ nom: 'Dee' })).rejects.toThrow();

  await onglet('Info').click();
  await button('Compact').click();
  await expect(main.getByText(/^Space freed/)).toBeVisible();

  await main.getByRole('button', { name: 'e2e_schema', exact: true }).first().click();
  await button('New collection').click();
  await dialog.getByLabel('Collection name').fill('traces');
  await dialog.getByLabel('Collection type').selectOption('capped');
  await dialog.getByLabel('Maximum size (bytes)').fill('4096');
  await dialog.getByRole('button', { name: 'Preview' }).click();
  await dialog.getByRole('button', { name: 'Execute' }).click();
  await expect(dialog).toHaveCount(0);
  expect((await db.listCollections({ name: 'traces' }).toArray())[0]).toMatchObject({ options: { capped: true } });

  await db.dropDatabase();
  await client.close();
});

test('GridFS : envoi, aperçu, propriétés, téléchargement et suppression', async ({ page }) => {
  const client = new MongoClient('mongodb://root:Test_pass_123@127.0.0.1:57017/');
  const db = client.db('e2e_fichiers');
  await db.dropDatabase();
  await db.createCollection('docs.files');
  await db.createCollection('docs.chunks');
  page.on('dialog', (dialog) => void dialog.accept());
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  await resume(page);

  const main = page.locator('main');
  const dialog = page.getByRole('dialog');
  const button = (name: string) => main.getByRole('button', { name, exact: true }).filter({ visible: true });
  const onglet = (name: string) => main.getByRole('tab', { name, exact: true }).filter({ visible: true });
  await page.locator('aside').getByRole('button', { name: 'Mongo', exact: true }).click();
  await button('e2e_fichiers').click();
  await button('docs').click();

  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  await main.locator('input[type=file]').setInputFiles([
    { name: 'point.png', mimeType: 'image/png', buffer: png },
    { name: 'page.html', mimeType: 'text/html', buffer: Buffer.from('<script>window.parent.document.title="x"</script>') },
  ]);
  await expect(main.getByText('2 in total')).toBeVisible();
  await button('Preview point.png').click();
  await expect.poll(() => dialog.locator('img').evaluate((img) => (img as unknown as { naturalWidth: number }).naturalWidth)).toBe(1);
  await dialog.getByRole('button', { name: 'Close' }).click();
  await button('Preview page.html').click();
  await expect(dialog.locator('pre')).toContainText('<script>');
  await dialog.getByRole('button', { name: 'Close' }).click();

  await button('Edit point.png').click();
  await dialog.getByLabel('File name').fill('pixel.png');
  await dialog.getByLabel('Metadata (JSON)').fill('{"auteur": "ana"}');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(main.getByRole('cell', { name: 'pixel.png', exact: true })).toBeVisible();
  await page.screenshot({ path: 'test-results/mongodb-gridfs.png' });
  const download = page.waitForEvent('download');
  await main.getByRole('row', { name: /pixel\.png/ }).getByRole('link', { name: 'Download' }).click();
  expect((await download).suggestedFilename()).toBe('pixel.png');
  await button('Delete pixel.png').click();
  await expect(main.getByText('1 in total')).toBeVisible();

  await onglet('Info').click();
  await button('Find orphan chunks').click();
  await expect(main.getByText('0 orphan chunks')).toBeVisible();
  await button('Delete the bucket').click();
  await dialog.getByRole('textbox').fill('docs');
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(async () => (await db.listCollections().toArray()).length).toBe(0);
  expect(problems).toEqual([]);

  await db.dropDatabase();
  await client.close();
});

test('serveur MongoDB : état, opérations, comptes et console', async ({ page }) => {
  const client = new MongoClient('mongodb://root:Test_pass_123@127.0.0.1:57017/');
  const db = client.db('e2e_comptes');
  await db.dropDatabase();
  await db.command({ dropAllUsersFromDatabase: 1 });
  page.on('dialog', (dialog) => void dialog.accept());
  await resume(page);

  const main = page.locator('main');
  const dialog = page.getByRole('dialog');
  const button = (name: string) => main.getByRole('button', { name, exact: true }).filter({ visible: true });
  const onglet = (name: string) => main.getByRole('tab', { name, exact: true }).filter({ visible: true });
  await page.locator('aside').getByRole('button', { name: 'Mongo', exact: true }).click();
  await onglet('Status').click();
  await expect(main.getByText('Standalone')).toBeVisible();
  await expect(main.getByText('Operations per second')).toBeVisible();
  await page.waitForTimeout(4500);
  await page.screenshot({ path: 'test-results/mongodb-serveur.png' });

  await onglet('Current operations').click();
  await expect(main.getByRole('button', { name: 'Refresh', exact: true }).filter({ visible: true })).toBeVisible();

  await onglet('Users and roles').click();
  await button('New account').click();
  await dialog.getByLabel('Authentication database').fill('e2e_comptes');
  await dialog.getByLabel('Username').fill('nina');
  await dialog.getByLabel('Password').fill('Mot-de-passe-9');
  await dialog.getByRole('button', { name: '+ Role' }).click();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(main.getByRole('cell', { name: 'nina', exact: true })).toBeVisible();
  await button('Delete nina').click();
  await expect(main.getByRole('cell', { name: 'nina', exact: true })).toHaveCount(0);

  await button('Console').click();
  await expect(main.getByRole('button', { name: 'Run', exact: true }).filter({ visible: true })).toBeVisible();

  await client.close();
});

test('connexion guidée : composée, testée, enregistrée puis relue sans le mot de passe', async ({ page }) => {
  page.on('dialog', (dialog) => void dialog.accept());
  await resume(page);
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('button', { name: 'Connections', exact: true }).click();
  await page.getByRole('button', { name: 'New connection' }).click();
  await page.getByLabel('Name').fill('Guidée');
  await page.getByLabel('Engine').selectOption('mongodb');
  await page.getByLabel('Input', { exact: false }).first().selectOption('guided');
  await page.getByLabel(/^Host/).fill('127.0.0.1:57017');
  await page.getByLabel('User', { exact: true }).fill('root');
  await page.getByLabel(/^Password/).fill('Test_pass_123');
  await page.getByLabel('Authentication database').fill('admin');
  await expect(page.locator('output.uri')).toHaveText('mongodb://root:***@127.0.0.1:57017/?authSource=admin&directConnection=true');
  await page.screenshot({ path: 'test-results/mongodb-connexion.png', fullPage: true });
  await page.getByRole('button', { name: 'Test', exact: false }).click();
  await expect(page.getByText(/7\.0/)).toBeVisible();
  await page.getByRole('button', { name: 'Save' }).click();

  const row = page.getByRole('row', { name: /Guidée/ });
  await expect(row).toContainText('root:***@127.0.0.1');
  await row.getByRole('button', { name: 'Edit' }).click();
  await page.getByLabel('Input', { exact: false }).first().selectOption('guided');
  await expect(page.getByLabel(/^Host/)).toHaveValue('127.0.0.1:57017');
  await expect(page.getByLabel(/^Password/)).toHaveValue('');
  // Sans rien toucher, l'URI enregistrée est conservée ; modifier exige le mot de passe.
  await page.getByLabel('Authentication database').fill('autre');
  await expect(page.getByRole('button', { name: 'Save' })).toBeDisabled();
  await page.getByRole('button', { name: 'Cancel' }).click();

  await row.getByRole('button', { name: 'Delete' }).click();
  await expect(row).toHaveCount(0);
});

test('corbeille : activation, suppression, restauration et vidage', async ({ page }) => {
  page.on('dialog', (dialog) => void dialog.accept());
  const client = new MongoClient('mongodb://root:Test_pass_123@127.0.0.1:57017/');
  const db = client.db('e2e_corbeille');
  await db.dropDatabase();
  await db.collection('notes').insertMany([{ titre: 'une' }, { titre: 'deux' }]);
  await resume(page);

  const aside = page.locator('aside');
  const main = page.locator('main');
  const button = (name: string) => main.getByRole('button', { name, exact: true });
  const onglet = (name: string) => main.getByRole('tab', { name, exact: true });
  await aside.getByRole('button', { name: 'Mongo', exact: true }).click();
  await aside.getByRole('button', { name: 'e2e_corbeille', exact: true }).click();
  await aside.getByRole('button', { name: 'notes', exact: true }).click();

  await onglet('Trash').click();
  await expect(main.getByText('Trash disabled')).toBeVisible();
  await button('Enable trash').click();
  await expect(main.getByText('kept for 30 days')).toBeVisible();

  await onglet('Documents').click();
  await button('Delete 1').click();
  await expect(main.getByRole('cell', { name: 'une', exact: true })).toHaveCount(0);

  await onglet('Trash').click();
  await expect(main.locator('pre').filter({ hasText: '"une"' })).toBeVisible();
  await page.screenshot({ path: 'test-results/mongodb-corbeille.png', fullPage: true });
  await main.getByLabel('Select 1').check();
  await button('Restore').click();
  await expect(main.getByText('1 document restored.')).toBeVisible();
  expect(await db.collection('notes').countDocuments()).toBe(2);

  await onglet('Documents').click();
  await button('Delete 1').click();
  await expect.poll(() => db.collection('notes').countDocuments()).toBe(1);
  await onglet('Trash').click();
  await button('Empty trash').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: 'Empty trash' })).toBeDisabled();
  await dialog.getByRole('textbox').fill('notes');
  await dialog.getByRole('button', { name: 'Empty trash' }).click();
  await expect.poll(() => db.collection('_trash_notes').countDocuments()).toBe(0);

  await client.close();
});

test('sauvegarde d’une base puis restauration vers une autre', async ({ page }) => {
  const client = new MongoClient('mongodb://root:Test_pass_123@127.0.0.1:57017/');
  await client.db('e2e_sauvegarde').dropDatabase();
  await client.db('e2e_restauree').dropDatabase();
  await client.db('e2e_sauvegarde').collection('notes').insertMany([{ titre: 'une' }, { titre: 'deux' }]);
  await resume(page);

  const aside = page.locator('aside');
  const main = page.locator('main');
  await aside.getByRole('button', { name: 'Mongo', exact: true }).click();
  await aside.getByRole('button', { name: 'e2e_sauvegarde', exact: true }).click();
  const link = main.getByRole('link', { name: 'Back up' });
  // Les outils officiels sont facultatifs sur la machine de test.
  test.skip(!(await link.waitFor({ timeout: 5000 }).then(() => true, () => false)), 'mongodump et mongorestore absents');
  const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
  expect(download.suggestedFilename()).toMatch(/^e2e_sauvegarde-.*\.archive\.gz$/);
  const archive = await download.path();

  await main.getByRole('button', { name: 'Restore…' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('mongodump archive').setInputFiles(archive);
  // La base d'origine a déjà ces collections : refus sans remplacement.
  await dialog.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('notes');
  await dialog.getByLabel('Target database').fill('e2e_restauree');
  await page.screenshot({ path: 'test-results/mongodb-restauration.png', fullPage: true });
  await dialog.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(dialog.getByRole('status')).toContainText('2 documents restored.');
  expect(await client.db('e2e_restauree').collection('notes').countDocuments()).toBe(2);
  await client.close();
});
