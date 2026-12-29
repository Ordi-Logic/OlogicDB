import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import oracledb from 'oracledb';

// S'exécute après 01-parcours.spec.ts, qui installe l'application et crée la connexion « Boutique ».
async function signIn(page: Page) {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && !/ (401|422) /.test(m.text()) && problems.push(m.text()));
  await page.goto('/');
  await page.getByLabel(/^(Username|Identifiant)$/).fill('admin');
  await page.getByLabel(/^(Password|Mot de passe)$/).fill('mot-de-passe-long');
  await page.getByRole('button', { name: /^(Sign in|Se connecter)$/ }).click();
  await expect(page.getByRole('heading', { name: 'Welcome, admin' })).toBeVisible();
  await page.locator('aside').getByRole('button', { name: 'Boutique', exact: true }).click();
  return problems;
}

test('diagramme relationnel', async ({ page }) => {
  const problems = await signIn(page);
  await page.locator('aside').getByRole('button', { name: 'Diagram main' }).click();

  const diagram = page.locator('.diagram');
  await expect(diagram.getByRole('button', { name: 'client', exact: true })).toBeVisible();
  await expect(diagram.getByRole('button', { name: 'facture', exact: true })).toBeVisible();
  await expect(diagram.locator('.diagram-link')).toHaveCount(1);
  await diagram.getByRole('button', { name: 'Fit' }).click();
  await page.screenshot({ path: 'test-results/diagramme.png' });
  await page.getByLabel('Theme').selectOption('dark');
  await page.screenshot({ path: 'test-results/diagramme-sombre.png' });
  await page.getByLabel('Theme').selectOption('light');

  const downloaded = page.waitForEvent('download');
  await diagram.getByRole('button', { name: 'Export as SVG' }).click();
  const file = await downloaded;
  expect(file.suggestedFilename()).toBe('main.svg');
  const svg = readFileSync(await file.path(), 'utf8');
  expect(svg).toContain('facture');
  expect(svg).toContain('fill:');

  await diagram.getByRole('button', { name: 'client', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'client' })).toBeVisible();
  expect(problems).toEqual([]);
});

test('comparaison de schémas', async ({ page }) => {
  const db = new Database('test-results/e2e-data/sqlite/ancienne.db');
  db.exec('create table client (id integer primary key)');
  db.close();
  const problems = await signIn(page);
  const created = await page.request.post('/api/connections', {
    headers: { 'x-ologicdb': '1' },
    data: { name: 'Ancienne', engine: 'sqlite', file: 'ancienne.db', userIds: [] },
  });
  expect(created.ok()).toBe(true);
  await page.reload();
  await page.locator('aside').getByRole('button', { name: 'Boutique', exact: true }).click();
  await page.locator('aside').getByRole('button', { name: 'Compare main' }).click();

  const compare = page.locator('.compare');
  const source = compare.getByRole('group', { name: /Source/ });
  const target = compare.getByRole('group', { name: /Target/ });
  await source.getByLabel('Database').selectOption('main');
  await target.getByLabel('Connection').selectOption({ label: 'Ancienne' });
  await target.getByLabel('Database').selectOption('main');
  await compare.getByRole('button', { name: 'Compare', exact: true }).click();
  await expect(compare.getByRole('cell', { name: 'facture', exact: true })).toBeVisible();
  await expect(compare.getByRole('cell', { name: 'client · email' }).first()).toBeVisible();
  await page.screenshot({ path: 'test-results/comparaison.png' });
  await compare.getByRole('button', { name: 'Open the script in the editor' }).click();
  await expect(page.locator('.query:visible .code-editor')).toContainText('create table');
  expect(problems).toEqual([]);
});

test('sauvegarde et restauration SQLite', async ({ page }) => {
  const problems = await signIn(page);
  const main = page.locator('.page.object:visible');
  const downloaded = page.waitForEvent('download');
  await main.getByRole('link', { name: 'Back up' }).click();
  const file = await downloaded;
  expect(file.suggestedFilename()).toMatch(/^main-.*\.db$/);
  const copy = 'test-results/sauvegarde.db';
  await file.saveAs(copy);
  expect(readFileSync(copy).subarray(0, 15).toString()).toBe('SQLite format 3');

  await main.getByRole('button', { name: 'Restore' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Backup file').setInputFiles(copy);
  // La base contient des tables : sans « remplacer », la restauration est refusée.
  await dialog.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('client');
  await dialog.getByLabel('Replace the database content').check();
  await dialog.getByLabel(/To confirm/).fill('main');
  await dialog.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(dialog.getByRole('status')).toHaveText('Restore complete.');
  expect(problems.filter((p) => !p.includes(' 409 '))).toEqual([]);
});

test('plan d’exécution', async ({ page }) => {
  const problems = await signIn(page);
  await page.locator('aside').getByRole('button', { name: 'Query main' }).click();
  await page.locator('.code-editor .view-lines').click();
  await page.keyboard.insertText("select * from facture where montant > 5");
  await page.locator('.query:visible').getByRole('button', { name: 'Explain', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('status')).toContainText('Full scan: ');
  await page.screenshot({ path: 'test-results/plan.png' });
  await dialog.getByRole('button', { name: 'Close' }).first().click();
  expect(problems).toEqual([]);
});

test('Oracle : connexion, données, diagramme, plan et sauvegarde', async ({ page }) => {
  test.skip(!process.env.OLOGICDB_IT, 'demande la base Oracle de test');
  test.setTimeout(180_000);
  page.setDefaultTimeout(60_000);
  const connection = await oracledb.getConnection({ user: 'system', password: 'Test_pass_123', connectString: '127.0.0.1:51521/FREEPDB1' });
  await connection.execute('drop user E2E cascade').catch(() => {});
  for (const sql of [
    'create user E2E no authentication',
    'grant unlimited tablespace to E2E',
    'create table E2E.CLIENT (ID number primary key, NOM varchar2(40))',
    'create table E2E.FACTURE (ID number primary key, CLIENT_ID number references E2E.CLIENT)',
    "insert into E2E.CLIENT values (1, 'Été')",
  ]) await connection.execute(sql, [], { autoCommit: true });
  await connection.close();

  const problems = await signIn(page);
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('button', { name: 'Connections', exact: true }).click();
  await page.getByRole('button', { name: 'New connection' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Oracle');
  await page.getByLabel('Engine').selectOption('oracle');
  await expect(page.getByLabel('Port')).toHaveValue('1521');
  await page.getByLabel('Port').fill('51521');
  await page.getByLabel('User', { exact: true }).fill('system');
  await page.getByLabel('Password', { exact: true }).fill('Test_pass_123');
  await page.getByLabel('Service name').fill('FREEPDB1');
  await page.getByRole('button', { name: 'Test', exact: true }).click();
  await expect(page.getByText(/Connection successful/)).toBeVisible();
  await page.getByRole('button', { name: 'Save' }).click();

  const aside = page.locator('aside');
  await aside.getByRole('button', { name: 'Explorer', exact: true }).click();
  await aside.getByRole('button', { name: 'Oracle', exact: true }).click();
  await aside.getByRole('button', { name: 'E2E', exact: true }).click();
  const main = page.locator('.page:visible');
  await expect(main.getByRole('button', { name: 'FACTURE', exact: true })).toBeVisible();
  await main.getByRole('button', { name: 'CLIENT', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'Été' })).toBeVisible();

  await aside.getByRole('button', { name: 'Diagram E2E' }).click();
  await expect(page.locator('.diagram .diagram-link')).toHaveCount(1, { timeout: 60_000 });
  await page.screenshot({ path: 'test-results/oracle-diagramme.png' });

  await aside.getByRole('button', { name: 'Query E2E' }).click();
  await page.locator('.query:visible .code-editor .view-lines').click();
  await page.keyboard.insertText('select * from CLIENT');
  await page.locator('.query:visible').getByRole('button', { name: 'Explain', exact: true }).click();
  const plan = page.getByRole('dialog');
  await expect(plan.getByRole('status')).toContainText('Full scan: ');
  await page.screenshot({ path: 'test-results/oracle-plan.png' });
  await plan.getByRole('button', { name: 'Close' }).first().click();

  await aside.getByRole('button', { name: 'E2E', exact: true }).click();
  const file = `DATA_PUMP_DIR:e2e-${Date.now()}.dmp`;
  await page.locator('.page:visible').getByRole('button', { name: 'Back up on the Oracle server' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(/File on the Oracle server/).fill(file);
  await dialog.getByRole('button', { name: 'Back up', exact: true }).click();
  await expect(dialog.getByRole('status')).toHaveText('Backup complete.', { timeout: 120_000 });
  await dialog.getByRole('button', { name: 'Close' }).last().click();
  await page.locator('.page:visible').getByRole('button', { name: 'Restore', exact: true }).click();
  await dialog.getByLabel(/File on the Oracle server/).fill(file);
  await dialog.getByLabel('Target database').fill('E2E_COPIE');
  await page.screenshot({ path: 'test-results/oracle-restauration.png' });
  await dialog.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(dialog.getByRole('status')).toHaveText('Restore complete.', { timeout: 120_000 });
  expect(problems).toEqual([]);
});
