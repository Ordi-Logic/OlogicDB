import { isIP } from 'node:net';
import { Client, Filter, InvalidCredentialsError, type Entry } from 'ldapts';
import type { LdapSettings } from '@ologicdb/shared';

const TIMEOUT_MS = 10_000;

export interface LdapIdentity {
  /** Identifiant permanent de l'entrée : le DN change quand on la déplace ou la renomme. */
  id: string;
  groups: string[];
}

const fill = (template: string, values: Record<string, string>) =>
  template.replace(/\{\{(username|dn)\}\}/g, (whole, key: string) => (key in values ? Filter.escape(values[key]!) : whole));

const list = (value: Entry[string] | undefined): string[] => (value === undefined ? [] : [value].flat().map(String));

async function connect(settings: LdapSettings): Promise<Client> {
  const url = new URL(settings.url);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const tls = { rejectUnauthorized: settings.tlsVerify, host, ...(isIP(host) ? {} : { servername: host }) };
  const secure = url.protocol === 'ldaps:';
  const client = new Client({
    url: settings.url, timeout: TIMEOUT_MS, connectTimeout: TIMEOUT_MS,
    ...(secure ? { tlsOptions: tls } : {}),
  });
  if (!secure && settings.startTls) await client.startTLS(tls);
  return client;
}

async function withClient<T>(settings: LdapSettings, password: string, fn: (client: Client) => Promise<T>): Promise<T> {
  const client = await connect(settings);
  try {
    if (settings.bindDn) await client.bind(settings.bindDn, password);
    return await fn(client);
  } finally {
    await client.unbind().catch(() => {});
  }
}

async function findEntry(client: Client, settings: LdapSettings, username: string): Promise<Entry | null> {
  const { searchEntries } = await client.search(settings.baseDn, {
    scope: 'sub',
    filter: fill(settings.userFilter, { username }),
    attributes: ['*', 'memberOf', 'entryUUID', 'objectGUID'],
    explicitBufferAttributes: ['objectGUID'],
  });
  // Un filtre qui désigne plusieurs personnes ne doit en authentifier aucune.
  return searchEntries.length === 1 ? searchEntries[0]! : null;
}

async function groupsOf(client: Client, settings: LdapSettings, entry: Entry, username: string): Promise<string[]> {
  const groups = list(entry.memberOf);
  if (settings.groupBaseDn) {
    const { searchEntries } = await client.search(settings.groupBaseDn, {
      scope: 'sub',
      filter: fill(settings.groupFilter, { dn: entry.dn, username }),
      attributes: ['cn'],
    });
    groups.push(...searchEntries.map((g) => g.dn));
  }
  return groups;
}

/** entryUUID (OpenLDAP et autres), objectGUID (Active Directory), à défaut le DN. */
function permanentId(entry: Entry): string {
  const [uuid] = list(entry.entryUUID);
  if (uuid) return uuid;
  const guid = [entry.objectGUID].flat()[0];
  return Buffer.isBuffer(guid) && guid.length ? guid.toString('hex') : entry.dn.toLowerCase();
}

/** null : identifiants refusés. Lève une erreur si l'annuaire ne répond pas. */
export function ldapAuthenticate(settings: LdapSettings, servicePassword: string, username: string, password: string): Promise<LdapIdentity | null> {
  // Un mot de passe vide ouvrirait une liaison anonyme, que le serveur accepte.
  if (!password) return Promise.resolve(null);
  return withClient(settings, servicePassword, async (client) => {
    const entry = await findEntry(client, settings, username);
    if (!entry) return null;
    const groups = await groupsOf(client, settings, entry, username);
    try {
      await client.bind(entry.dn, password);
    } catch (err) {
      if (err instanceof InvalidCredentialsError) return null;
      throw err;
    }
    return { id: permanentId(entry), groups };
  });
}

/** Vérifie la liaison et la base de recherche ; avec un identifiant, indique ses groupes. */
export function ldapTest(settings: LdapSettings, servicePassword: string, username: string) {
  return withClient(settings, servicePassword, async (client) => {
    if (!username) {
      await client.search(settings.baseDn, { scope: 'base', filter: '(objectClass=*)' });
      return { found: null };
    }
    const entry = await findEntry(client, settings, username);
    return { found: entry && { dn: entry.dn, groups: await groupsOf(client, settings, entry, username) } };
  });
}
