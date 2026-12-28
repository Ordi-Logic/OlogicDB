import { Client } from 'ldapts';

/** Annuaire de test (docker-compose.test.yml). */
export const LDAP_URL = 'ldap://127.0.0.1:53389';
export const LDAPS_URL = 'ldaps://127.0.0.1:53636';
export const DIRECTORY_PASSWORD = 'mot-de-passe-annuaire';
export const LDAP = {
  url: LDAP_URL,
  bindDn: 'cn=admin,dc=example,dc=org',
  bindPassword: 'Test_pass_123',
  baseDn: 'ou=people,dc=example,dc=org',
  groupBaseDn: 'ou=groups,dc=example,dc=org',
  groupFilter: '(uniqueMember={{dn}})',
};
export const OIDC = {
  label: 'Dex',
  issuer: 'http://127.0.0.1:55556/dex',
  clientId: 'ologicdb',
  clientSecret: 'secret-du-client-de-test',
  publicUrl: 'http://127.0.0.1:3399',
  scopes: 'openid profile email groups',
};

/** ada : administratrice ; bob : éditeur ; eve : aucun groupe ; root : homonyme d'un compte local. */
export async function seedDirectory() {
  const client = new Client({ url: LDAP_URL });
  await client.bind(LDAP.bindDn, LDAP.bindPassword);
  const add = (dn: string, attributes: Record<string, string | string[]>) =>
    client.add(dn, attributes).catch((err: { code?: number }) => {
      if (err.code !== 68) throw err; // l'entrée existe déjà
    });
  const dn = (uid: string) => `uid=${uid},${LDAP.baseDn}`;
  await add(LDAP.baseDn, { objectClass: 'organizationalUnit' });
  await add(LDAP.groupBaseDn, { objectClass: 'organizationalUnit' });
  for (const uid of ['ada', 'bob', 'eve', 'root']) {
    await add(dn(uid), { objectClass: 'inetOrgPerson', cn: uid, sn: uid, mail: `${uid}@example.org`, userPassword: DIRECTORY_PASSWORD });
  }
  await add(`cn=ologicdb-admins,${LDAP.groupBaseDn}`, { objectClass: 'groupOfUniqueNames', uniqueMember: dn('ada') });
  await add(`cn=ologicdb-editors,${LDAP.groupBaseDn}`, { objectClass: 'groupOfUniqueNames', uniqueMember: dn('bob') });
  await client.unbind();
}
