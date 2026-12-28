import { expect, test } from '@playwright/test';
import { DIRECTORY_PASSWORD, LDAP, OIDC, seedDirectory } from '../test/directory';

// S'exécute après 01-parcours.spec.ts, qui installe l'application.
test.skip(!process.env.OLOGICDB_IT, 'annuaire et fournisseur SSO de test requis');

test('réglage de LDAP et du SSO, puis connexion par chacun', async ({ page }) => {
  await seedDirectory();
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));

  const signIn = async (username: string, password: string) => {
    await page.getByLabel(/^(Username|Identifiant)$/).fill(username);
    await page.getByLabel(/^(Password|Mot de passe)$/).fill(password);
    await page.getByRole('button', { name: /^(Sign in|Se connecter)$/ }).click();
  };
  const signOut = async () => {
    await page.getByRole('button', { name: /^(Sign out|Se déconnecter)$/ }).click();
    await expect(page.getByRole('button', { name: /^(Sign in|Se connecter)$/ })).toBeVisible();
  };

  await page.goto('/');
  await signIn('admin', 'mot-de-passe-long');
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('button', { name: 'Authentication', exact: true }).click();

  await page.getByLabel('Enable LDAP authentication').check();
  const ldap = page.getByRole('group', { name: 'LDAP / Active Directory' });
  await ldap.getByLabel('Server address').fill(LDAP.url);
  await ldap.getByLabel('Service account (DN)').fill(LDAP.bindDn);
  await ldap.getByLabel('Service account password').fill(LDAP.bindPassword);
  await ldap.getByLabel('User search base').fill(LDAP.baseDn);
  await ldap.getByLabel('Group search base').fill(LDAP.groupBaseDn);
  await ldap.getByLabel('Group filter').fill(LDAP.groupFilter);
  await ldap.getByLabel('Editors group').fill('ologicdb-editors');
  await ldap.getByLabel('Username to check (optional)').fill('bob');
  await ldap.getByRole('button', { name: 'Test the directory' }).click();
  await expect(ldap.getByRole('status')).toContainText('uid=bob');

  await page.getByLabel('Enable single sign-on').check();
  const sso = page.getByRole('group', { name: 'SSO (OpenID Connect)' });
  await sso.getByLabel('Button label').fill(OIDC.label);
  await sso.getByLabel('Issuer address').fill(OIDC.issuer);
  await sso.getByLabel('Client ID').fill(OIDC.clientId);
  await sso.getByLabel('Client secret').fill(OIDC.clientSecret);
  await expect(sso.getByText(`${OIDC.publicUrl}/api/auth/oidc/callback`)).toBeVisible();
  await sso.getByLabel('Requested scopes').fill(OIDC.scopes);
  await sso.getByLabel('Administrators group').fill('ologicdb-admins');
  await sso.getByLabel('Default role').selectOption('none');
  await sso.getByRole('button', { name: 'Test the provider' }).click();
  await expect(sso.getByRole('status')).toContainText(OIDC.issuer);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();
  // Le secret enregistré ne revient pas dans la page.
  await expect(sso.getByLabel('Client secret')).toHaveValue('');
  await signOut();

  // LDAP : compte créé à la première connexion, sans page de mot de passe.
  await signIn('bob', DIRECTORY_PASSWORD);
  await expect(page.getByRole('heading', { name: /bob/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^(My account|Mon compte)$/ })).toHaveCount(0);
  await signOut();

  // SSO : un compte hors groupe est refusé avec un message.
  const provider = async (username: string) => {
    await page.getByRole('link', { name: /Dex/ }).click();
    await page.locator('input[name="login"]').fill(username);
    await page.locator('input[name="password"]').fill(DIRECTORY_PASSWORD);
    await page.locator('button[type="submit"]').click();
  };
  await provider('eve');
  await expect(page.getByRole('alert')).toContainText(/not allowed|pas autorisé/);
  expect(new URL(page.url()).search).toBe('');

  await provider('ada');
  await expect(page.getByRole('heading', { name: /ada/ })).toBeVisible();
  await page.getByRole('button', { name: /^(Users|Utilisateurs)$/ }).click();
  await expect(page.getByRole('row', { name: /^bob LDAP/ })).toBeVisible();
  await expect(page.getByRole('row', { name: /^ada SSO/ })).toBeVisible();
  await page.getByRole('button', { name: /^(Audit log|Journal)$/ }).click();
  await page.getByRole('tab', { name: /^(Access and configuration|Accès et configuration)$/ }).click();
  await expect(page.getByRole('cell', { name: 'account_not_allowed' })).toBeVisible();

  expect(problems).toEqual([]);
});
