import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';

// S'exécute après 01-parcours.spec.ts, qui installe l'application et crée la connexion « Boutique ».
test('assistant IA : réglage, proposition dans l’éditeur, rien d’exécuté', async ({ page }) => {
  // Faux serveur compatible OpenAI, à la place d'un modèle.
  const received: string[] = [];
  const provider = createServer((req, res) => {
    let data = '';
    req.on('data', (chunk) => (data += chunk));
    req.on('end', () => {
      received.push(data);
      const content = JSON.stringify({ query: 'select email from client', explanation: 'Les adresses des clients.' });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }] }));
    });
  });
  await new Promise<void>((resolve) => provider.listen(0, '127.0.0.1', resolve));

  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));

  await page.goto('/');
  await page.getByLabel(/^(Username|Identifiant)$/).fill('admin');
  await page.getByLabel(/^(Password|Mot de passe)$/).fill('mot-de-passe-long');
  await page.getByRole('button', { name: /^(Sign in|Se connecter)$/ }).click();

  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('button', { name: 'AI assistant', exact: true }).click();
  await page.getByLabel('Enable the AI assistant').check();
  await page.getByLabel('Provider').selectOption('openai');
  await page.getByLabel('API address').fill(`http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`);
  await page.getByLabel('Model', { exact: true }).fill('local');
  await page.getByRole('button', { name: 'Test', exact: true }).click();
  await expect(page.getByText('The provider answers.')).toBeVisible();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Connections', exact: true }).click();
  await page.getByRole('row', { name: /Boutique/ }).getByRole('button', { name: 'Edit' }).click();
  await page.getByLabel('Offer the AI assistant on this connection').check();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('row', { name: /Boutique/ })).toBeVisible();

  await page.getByRole('button', { name: 'Explorer', exact: true }).click();
  const aside = page.locator('aside');
  await aside.getByRole('button', { name: 'Boutique', exact: true }).click();
  await aside.getByRole('button', { name: 'Query main' }).click();
  await page.getByLabel('Describe the query you need').fill('Les courriels des clients');
  await page.getByRole('button', { name: 'See what is sent' }).click();
  const preview = page.getByTestId('assistant-preview');
  await expect(preview).toContainText('email TEXT');
  await expect(preview).not.toContainText('ada@example.org');

  received.length = 0;
  await page.getByRole('button', { name: 'Suggest a query' }).click();
  await expect(page.getByText('Les adresses des clients.')).toBeVisible();
  await expect(page.locator('.code-editor .view-lines')).toContainText('select email from client');
  // La requête attend d'être lancée par l'utilisateur.
  await expect(page.locator('.grid')).toHaveCount(0);
  expect(received).toHaveLength(1);
  expect(received[0]).not.toContain('ada@example.org');
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'ada@example.org' })).toBeVisible();

  expect(problems).toEqual([]);
  provider.close();
});
