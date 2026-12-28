import { expect, test } from '@playwright/test';

// S'exécute après 01-parcours.spec.ts, qui installe l'application et crée la connexion « Boutique ».
test('éditeur de requêtes et constructeur visuel', async ({ page }) => {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && !/ (401|422) /.test(m.text()) && problems.push(m.text()));

  await page.goto('/');
  await page.getByLabel(/^(Username|Identifiant)$/).fill('admin');
  await page.getByLabel(/^(Password|Mot de passe)$/).fill('mot-de-passe-long');
  await page.getByRole('button', { name: /^(Sign in|Se connecter)$/ }).click();
  await expect(page.getByRole('heading', { name: 'Welcome, admin' })).toBeVisible();

  const aside = page.locator('aside');
  await aside.getByRole('button', { name: 'Boutique', exact: true }).click();
  await aside.getByRole('button', { name: 'Query main' }).click();

  // Saisie, autocomplétion sur les tables, exécution au clavier.
  const editor = page.locator('.code-editor');
  await editor.locator('.view-lines').click();
  await page.keyboard.type('select email from cli');
  await expect(page.locator('.suggest-widget')).toContainText('client');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+Enter');
  await expect(page.getByRole('cell', { name: 'ada@example.org' })).toBeVisible();
  await expect(page.getByText('1 row(s)')).toBeVisible();

  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByLabel('Query name').fill('Courriels');
  await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Saved queries (1)')).toBeVisible();
  await expect(page.getByText('History (1)')).toBeVisible();

  // Une requête interminable s'interrompt, sans bloquer le serveur.
  await editor.locator('.view-lines').click();
  await page.keyboard.press('Control+A');
  await page.keyboard.insertText('with recursive n(i) as (select 1 union all select i + 1 from n) select count(*) from n');
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.getByText('Query stopped.')).toBeVisible();

  await page.getByText('Saved queries (1)').click();
  await page.getByRole('button', { name: 'Courriels', exact: true }).click();
  await expect(editor).toContainText('select email from client');
  await page.screenshot({ path: 'test-results/requete.png' });

  // Constructeur : jointure et agrégat.
  await aside.getByRole('button', { name: 'Builder main' }).click();
  const builder = page.locator('.builder:visible');
  await builder.getByLabel('Table', { exact: true }).selectOption('facture');
  await builder.getByRole('button', { name: '+ Join' }).click();
  await builder.getByLabel('Joined table', { exact: true }).selectOption('client');
  await builder.getByLabel('Left column').selectOption('0:client_id');
  await builder.getByLabel('Joined table column').selectOption('id');
  await builder.getByRole('button', { name: '+ Column' }).click();
  await builder.getByLabel('Column', { exact: true }).selectOption('1:email');
  await builder.getByRole('button', { name: '+ Column' }).click();
  await builder.getByLabel('Aggregate').last().selectOption('sum');
  await builder.getByLabel('Column', { exact: true }).last().selectOption('0:montant');
  await builder.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(builder.locator('pre')).toContainText('group by');
  await expect(builder.getByRole('cell', { name: '72600' })).toBeVisible();
  await page.screenshot({ path: 'test-results/constructeur.png' });

  await builder.getByRole('button', { name: 'Open in editor' }).click();
  await page.locator('.query:visible').getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.locator('.query:visible').getByRole('cell', { name: '72600' })).toBeVisible();

  await page.getByLabel('Theme').selectOption('dark');
  await expect(page.locator('.query:visible .monaco-editor.vs-dark')).toBeVisible();
  await page.screenshot({ path: 'test-results/requete-sombre.png' });
  expect(problems).toEqual([]);
});
