/** URI MongoDB ↔ formulaire guidé, sans perte et sans dépendance. */

export const MONGO_MECHANISMS = ['SCRAM-SHA-256', 'SCRAM-SHA-1', 'MONGODB-X509', 'PLAIN'] as const;
export const READ_PREFERENCES = ['primary', 'primaryPreferred', 'secondary', 'secondaryPreferred', 'nearest'] as const;
export const COMPRESSORS = ['zstd', 'snappy', 'zlib'] as const;
/** Options que le formulaire sait montrer, dans l'ordre où il les écrit. */
const OPTIONS = [
  'replicaSet', 'authSource', 'authMechanism', 'tls', 'tlsAllowInvalidCertificates', 'readPreference', 'w', 'retryWrites',
  'compressors', 'connectTimeoutMS', 'directConnection', 'appName',
] as const;
export type UriOption = (typeof OPTIONS)[number];

export interface UriForm {
  srv: boolean;
  /** `hôte` ou `hôte:port`. */
  hosts: string[];
  username: string;
  password: string;
  database: string;
  /** Valeur vide : option absente de l'URI. */
  options: Record<UriOption, string>;
}

export const emptyUriForm = (): UriForm => ({
  srv: false,
  hosts: ['localhost:27017'],
  username: '',
  password: '',
  database: '',
  options: Object.fromEntries(OPTIONS.map((o) => [o, ''])) as Record<UriOption, string>,
});

export function buildUri({ srv, hosts, username, password, database, options }: UriForm): string {
  const account = username ? `${encodeURIComponent(username)}${password ? `:${encodeURIComponent(password)}` : ''}@` : '';
  const query = OPTIONS.filter((o) => options[o] !== '').map((o) => `${o}=${encodeURIComponent(options[o]).replace(/%2C/g, ',')}`).join('&');
  const path = database || query ? `/${encodeURIComponent(database)}` : '';
  return `mongodb${srv ? '+srv' : ''}://${account}${hosts.map((h) => h.trim()).filter(Boolean).join(',')}${path}${query ? `?${query}` : ''}`;
}

/** null : l'URI contient quelque chose que le formulaire perdrait ; elle reste en saisie brute. */
export function parseUri(uri: string): UriForm | null {
  const match = /^mongodb(\+srv)?:\/\/(?:([^:@/?#]*)(?::([^@/?#]*))?@)?([^@/?#]+)(?:\/([^?#]*))?(?:\?([^#]*))?$/.exec(uri.trim());
  if (!match) return null;
  const [, srv, username = '', password = '', hosts = '', database = '', query = ''] = match;
  const form = emptyUriForm();
  try {
    Object.assign(form, {
      srv: !!srv,
      hosts: hosts.split(','),
      username: decodeURIComponent(username),
      password: decodeURIComponent(password),
      database: decodeURIComponent(database),
    });
    for (const pair of query.split('&').filter(Boolean)) {
      const at = pair.indexOf('=');
      const name = pair.slice(0, at);
      // Les noms d'options ne tiennent pas compte de la casse.
      const option = OPTIONS.find((o) => o.toLowerCase() === name.toLowerCase());
      const value = decodeURIComponent(pair.slice(at + 1));
      if (at < 1 || !option || !value || form.options[option]) return null;
      form.options[option] = value;
    }
  } catch {
    return null;
  }
  const { options } = form;
  const booleans = [options.tls, options.tlsAllowInvalidCertificates, options.retryWrites, options.directConnection];
  if (booleans.some((v) => v && v !== 'true' && v !== 'false')) return null;
  if (options.authMechanism && !(MONGO_MECHANISMS as readonly string[]).includes(options.authMechanism)) return null;
  if (options.readPreference && !(READ_PREFERENCES as readonly string[]).includes(options.readPreference)) return null;
  return form;
}

/** Aperçu affichable : le mot de passe est remplacé. */
export const previewUri = (form: UriForm) => buildUri({ ...form, password: '' }).replace(/^([a-z+]+:\/\/[^@/]+)@/, form.password ? '$1:***@' : '$1@');
