import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

// S'exécute après 01-parcours.spec.ts, qui installe l'application et crée la connexion « Boutique ».
test('assistant de rapport : lien proposé, sous-totaux, graphique, enregistrement et PDF', async ({ page }) => {
  test.setTimeout(150_000);
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && !/ (401|422|429) /.test(m.text()) && problems.push(m.text()));

  await page.goto('/');
  await page.getByLabel(/^(Username|Identifiant)$/).fill('admin');
  await page.getByLabel(/^(Password|Mot de passe)$/).fill('mot-de-passe-long');
  // Les parcours précédents ont pu épuiser la limite de connexions par minute.
  await expect(async () => {
    await page.getByRole('button', { name: /^(Sign in|Se connecter)$/ }).click();
    await expect(page.getByRole('heading', { name: /admin/ })).toBeVisible({ timeout: 2000 });
  }).toPass({ intervals: [10_000], timeout: 90_000 });
  await page.getByLabel(/^(Language|Langue)$/).selectOption('fr');
  await page.getByLabel('Thème').selectOption('light');

  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('button', { name: 'Rapports', exact: true }).click();
  const reports = page.locator('.reports-page');
  await reports.getByRole('button', { name: 'Nouveau rapport' }).click();

  // 1. Données : SQLite n'a qu'une base, choisie d'office.
  const first = reports.getByRole('group', { name: 'Source 1' });
  await first.getByLabel('Connexion').selectOption({ label: 'Boutique' });
  await expect(first.getByLabel('Base')).toHaveValue('main');
  await first.getByLabel('Table ou collection').selectOption({ label: 'facture' });
  await reports.getByRole('button', { name: '+ Source' }).click();
  await reports.getByRole('group', { name: 'Source 2' }).getByLabel('Table ou collection').selectOption({ label: 'client' });

  // 2. Liens : proposé d'après la clé étrangère.
  await reports.getByRole('tab', { name: '2. Liens' }).click();
  await expect(reports.getByLabel('Colonne de gauche')).toHaveValue('0:client_id');
  await expect(reports.getByLabel('Colonne de la table jointe')).toHaveValue('id');

  // 3. Colonnes.
  await reports.getByRole('tab', { name: '3. Colonnes et filtres' }).click();
  const add = reports.getByRole('combobox', { name: '+ Colonne' });
  await add.selectOption('0:id');
  await add.selectOption('0:montant');
  await reports.getByLabel('Libellé montant').or(reports.getByLabel('Libellé facture.montant')).fill('Montant');
  await reports.getByLabel('Format facture.montant').selectOption('currency');
  await reports.getByRole('button', { name: '+ Filtre' }).click();
  await reports.getByLabel('Colonne filtrée').selectOption('0:id');
  await reports.getByLabel('Opérateur').selectOption('lte');
  await reports.getByLabel('Valeur', { exact: true }).fill('60');

  // 4. Groupes et calculs.
  await reports.getByRole('tab', { name: '4. Groupes et calculs' }).click();
  await reports.getByRole('button', { name: '+ Groupe' }).click();
  await reports.getByLabel('Grouper par').selectOption('1:email');
  await reports.getByRole('button', { name: '+ Calcul' }).click();
  await reports.getByLabel('Agrégat').selectOption('sum');
  await reports.getByLabel('Colonne', { exact: true }).selectOption('0:montant');
  await reports.getByLabel('Format', { exact: true }).selectOption('currency');

  // 5. Présentation.
  await reports.getByRole('tab', { name: '5. Présentation' }).click();
  await reports.getByLabel('Titre', { exact: true }).fill('Factures par client');
  await reports.getByLabel('Pied de page').fill('Boutique, usage interne');
  await reports.getByLabel('Graphique').selectOption('bar');

  // 6. Aperçu : 1 à 60, à 10 $ par numéro.
  await reports.getByRole('tab', { name: '6. Aperçu' }).click();
  const paper = reports.locator('.report-paper');
  await expect(paper.getByRole('heading', { name: 'Factures par client' })).toBeVisible();
  await expect(paper.locator('tr.grand-total')).toContainText(/18\s300,00/);
  await expect(paper.locator('tr.subtotal')).toContainText('Sous-total ada@example.org');
  await expect(paper.locator('.report-chart rect.bar')).toHaveCount(1);
  await page.screenshot({ path: 'test-results/rapport.png' });

  await reports.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await page.getByRole('dialog').getByLabel('Nom').fill('Factures');
  await page.getByRole('dialog').getByRole('button', { name: 'Enregistrer' }).click();
  await expect(reports.getByRole('heading', { name: 'Factures', exact: true })).toBeVisible();

  const download = page.waitForEvent('download');
  await reports.getByRole('button', { name: 'Exporter en CSV' }).click();
  const csv = readFileSync(await (await download).path(), 'utf8');
  expect(csv.split('\r\n')).toHaveLength(62);
  expect(csv).toContain('ada@example.org,1,10');

  // Impression : la feuille seule, sur toutes les pages nécessaires.
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('aside')).toBeHidden();
  await expect(reports.getByRole('button', { name: 'Imprimer / PDF' })).toBeHidden();
  const pdf = await page.pdf({ path: 'test-results/rapport.pdf', preferCSSPageSize: true });
  expect(pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)!.length).toBeGreaterThan(1);
  await page.emulateMedia({ media: 'screen' });

  // Le rapport se rouvre depuis la liste, directement sur son aperçu.
  await reports.getByRole('button', { name: '← Mes rapports' }).click();
  await reports.getByRole('button', { name: 'Factures', exact: true }).click();
  await expect(paper.locator('tr.grand-total')).toContainText(/18\s300,00/);
  await reports.getByRole('button', { name: '← Mes rapports' }).click();
  await reports.getByRole('button', { name: 'Supprimer Factures' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Supprimer' }).click();
  await expect(reports.getByText('Aucun rapport enregistré.')).toBeVisible();

  await page.getByLabel('Langue').selectOption('en');
  await page.getByLabel('Theme').selectOption('system');
  expect(problems).toEqual([]);
});
