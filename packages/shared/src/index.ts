import { z } from 'zod';
import { AGGREGATES, AI_DEFAULT_MODEL, AI_PROVIDERS, BULK_OPS, CHART_TYPES, CONVERT_TYPES, CURRENCIES, DATE_BUCKETS, PAPER_SIZES, REPORT_AGGREGATES, REPORT_FORMATS, REPORT_MAX_GROUPS, REPORT_MAX_SOURCES, DEFAULT_ROLES, ENGINES, FILE_SORTS, FILTER_OPS, GRANT_LEVELS, GRANULARITIES, IMPORT_MAX_SIZE, TRASH_DAYS_MAX, VALIDATION_ACTIONS, VALIDATION_LEVELS, LANGUAGES, MAX_SELECTION, ROLES, THEMES } from './model';

export * from './model';

export const licenseKeySchema = z.object({ key: z.string().trim().min(1).max(4096) });
export const usernameSchema = z.string().trim().min(3).max(64).regex(/^[\p{L}\p{N}._@-]+$/u);
export const passwordSchema = z.string().min(10).max(200);
export const loginSchema = z.object({ username: z.string().trim().min(1).max(200), password: z.string().min(1).max(200) });
export const setupSchema = z.object({
  token: z.string().min(1),
  store: z.discriminatedUnion('type', [
    z.object({ type: z.literal('sqlite') }),
    z.object({
      type: z.literal('mongodb'),
      uri: z.string().regex(/^mongodb(\+srv)?:\/\//),
      database: z.string().regex(/^[A-Za-z0-9_-]{1,60}$/),
    }),
  ]),
  admin: z.object({ username: usernameSchema, password: passwordSchema }),
  language: z.enum(LANGUAGES),
});
export type SetupInput = z.infer<typeof setupSchema>;
export const preferencesSchema = z.object({ language: z.enum(LANGUAGES), theme: z.enum(THEMES) }).partial();
export const passwordChangeSchema = z.object({ current: z.string().max(200), next: passwordSchema });
export const userCreateSchema = z.object({ username: usernameSchema, password: passwordSchema, role: z.enum(ROLES) });
export const userUpdateSchema = z
  .object({ role: z.enum(ROLES), disabled: z.boolean(), password: passwordSchema })
  .partial();
export const connectionSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    engine: z.enum(ENGINES),
    host: z.string().trim().max(255).default(''),
    port: z.number().int().min(1).max(65535).optional(),
    username: z.string().max(128).default(''),
    /** Absent à la mise à jour : le mot de passe enregistré est conservé. */
    password: z.string().max(512).optional(),
    /** Compte base en lecture seule : les lecteurs peuvent alors saisir des requêtes avec lui. */
    readUsername: z.string().max(128).default(''),
    readPassword: z.string().max(512).optional(),
    database: z.string().max(128).default(''),
    file: z.string().max(1024).default(''),
    tls: z.boolean().default(false),
    tlsVerify: z.boolean().default(true),
    /** MongoDB : enregistrement DNS SRV (mongodb+srv). */
    srv: z.boolean().default(false),
    /** MongoDB : saisie par URI brute. */
    useUri: z.boolean().default(false),
    /** Absente à la mise à jour : l'URI enregistrée est conservée. Jamais renvoyée en clair. */
    uri: z.string().trim().max(4096).regex(/^(mongodb(\+srv)?:\/\/\S+)?$/).optional(),
    userIds: z.array(z.string()).default([]),
    /** L'assistant IA peut recevoir le schéma de cette connexion. */
    ai: z.boolean().default(false),
  })
  .superRefine((c, ctx) => {
    const required = c.engine === 'sqlite' ? 'file' : 'host';
    if (c.useUri && c.engine !== 'mongodb') ctx.addIssue({ code: 'custom', path: ['useUri'], message: 'unsupported' });
    else if (!c.useUri && !c[required]) ctx.addIssue({ code: 'custom', path: [required], message: 'required' });
    // Oracle : la base est le nom de service, recopié dans la chaîne de connexion avec l'hôte.
    if (c.engine === 'oracle') {
      if (!/^[\w.$#-]+$/.test(c.database)) ctx.addIssue({ code: 'custom', path: ['database'], message: 'required' });
      if (c.host && !/^[\w.:[\]-]+$/.test(c.host)) ctx.addIssue({ code: 'custom', path: ['host'], message: 'invalid' });
    }
  });
export type ConnectionInput = z.input<typeof connectionSchema>;
export type ConnectionData = Omit<z.output<typeof connectionSchema>, 'password' | 'readPassword' | 'uri'>;
export interface Connection extends ConnectionData {
  id: string;
  disabled: boolean;
  hasPassword: boolean;
  hasReadPassword: boolean;
  /** URI enregistrée, secrets remplacés par `***`. */
  uriMasked?: string;
}

const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const values = z.record(z.string(), scalar);
const target = z.object({ db: z.string().min(1), schema: z.string().optional(), name: z.string().min(1) });
const filters = z
  .array(z.object({ column: z.string().min(1), op: z.enum(FILTER_OPS), value: z.string().max(10_000).optional() }))
  .max(20)
  .default([]);
const sort = z.array(z.object({ column: z.string().min(1), dir: z.enum(['asc', 'desc']) })).max(5).default([]);

export const browseSchema = target.extend({
  filters,
  sort,
  limit: z.number().int().min(1).max(500).default(50),
  offset: z.number().int().min(0).default(0),
});
export const countSchema = target.extend({ filters });
export const exportSchema = target.extend({ filters, sort, format: z.enum(['csv', 'json']) });
export const insertSchema = target.extend({ values: values.optional(), document: z.string().optional() });
export const updateSchema = insertSchema.extend({ key: values, original: z.string().optional(), changeId: z.boolean().optional() });
export const deleteSchema = target.extend({ key: values });

const database = z.string().min(1);
const queryText = z.string().trim().min(1).max(100_000);
const limit = z.number().int().min(1).max(10_000).default(1000);
const tableRef = z.object({ schema: z.string().optional(), name: z.string().min(1) });
const columnRef = z.object({ table: z.number().int().min(0).max(10), column: z.string().min(1) });

export const querySchema = z.object({ db: database, text: queryText, limit });
export const saveQuerySchema = z.object({ db: database, text: queryText, name: z.string().trim().min(1).max(80) });
export const buildSchema = z.object({
  db: database,
  spec: z.object({
    from: tableRef,
    joins: z.array(z.object({ type: z.enum(['inner', 'left']), table: tableRef, left: columnRef, right: z.string().min(1) })).max(10),
    columns: z
      .array(columnRef.extend({ aggregate: z.enum(AGGREGATES).optional() }))
      .max(100)
      .refine((cols) => cols.every((c) => c.column !== '*' || c.aggregate === 'count'), 'count'),
    filters: z.array(columnRef.extend({ op: z.enum(FILTER_OPS), value: z.string().max(10_000).optional() })).max(20),
    sort: z.array(z.object({ output: z.number().int().min(0).max(99), dir: z.enum(['asc', 'desc']) })).max(5),
    limit,
  }),
});

const reportRef = z.object({ source: z.number().int().min(0).max(REPORT_MAX_SOURCES - 1), column: z.string().min(1).max(256) });
const reportColumn = reportRef.extend({ label: z.string().max(120), format: z.enum(REPORT_FORMATS) });
const reportText = z.string().max(300);
const direction = z.enum(['asc', 'desc']);

export const reportSpecSchema = z
  .object({
    sources: z
      .array(z.object({ connectionId: z.string().min(1), db: database, schema: z.string().optional(), name: z.string().min(1) }))
      .min(1)
      .max(REPORT_MAX_SOURCES),
    joins: z
      .array(z.object({ type: z.enum(['inner', 'left']), on: z.array(z.object({ left: reportRef, right: z.string().min(1).max(256) })).min(1).max(5) }))
      .max(REPORT_MAX_SOURCES - 1),
    columns: z.array(reportColumn).max(100),
    filters: z.array(reportRef.extend({ op: z.enum(FILTER_OPS), value: z.string().max(10_000).optional() })).max(20),
    groups: z.array(reportColumn.extend({ bucket: z.enum(DATE_BUCKETS).optional(), dir: direction })).max(REPORT_MAX_GROUPS),
    measures: z.array(reportColumn.extend({ fn: z.enum(REPORT_AGGREGATES) })).max(20),
    sort: z.array(z.object({ column: z.number().int().min(0).max(99), dir: direction })).max(5),
    summaryOnly: z.boolean(),
    title: reportText,
    subtitle: reportText,
    footer: reportText,
    paper: z.enum(PAPER_SIZES),
    landscape: z.boolean(),
    currency: z.enum(CURRENCIES),
    chart: z.object({ type: z.enum(CHART_TYPES), measure: z.number().int().min(0).max(19) }).optional(),
  })
  .superRefine((spec, ctx) => {
    const issue = (path: string) => ctx.addIssue({ code: 'custom', path: [path], message: 'invalid' });
    const count = spec.sources.length;
    if (spec.joins.length !== count - 1) issue('joins');
    // Une jointure ne s'appuie que sur les sources qui la précèdent.
    if (spec.joins.some((j, i) => j.on.some((o) => o.left.source > i))) issue('joins');
    for (const key of ['columns', 'filters', 'groups', 'measures'] as const) {
      if (spec[key].some((r) => r.source >= count)) issue(key);
    }
    if ([...spec.columns, ...spec.filters, ...spec.groups].some((r) => r.column === '*')) issue('columns');
    if (spec.measures.some((m) => m.column === '*' && m.fn !== 'count')) issue('measures');
    if (!spec.summaryOnly && !spec.columns.length) issue('columns');
    if (spec.sort.some((s) => s.column >= spec.columns.length)) issue('sort');
    if (spec.chart && (!spec.groups.length || spec.chart.measure >= spec.measures.length)) issue('chart');
  });
export const reportRunSchema = z.object({ spec: reportSpecSchema });
export const reportSaveSchema = z.object({ name: z.string().trim().min(1).max(80), spec: reportSpecSchema });

const newName = z.string().trim().min(1).max(128).refine((s) => !s.includes('\0'), 'name');
const existing = z.string().min(1).max(256);
/** Type de colonne : mots, taille entre parenthèses, tableau. Rien qui puisse clore l'instruction. */
const columnType = z
  .string()
  .trim()
  .max(80)
  .regex(/^[A-Za-z_][A-Za-z0-9_ ]*(\(\s*(\d+( +(char|byte))?|max)\s*(,\s*-?\d+\s*)?\))?[A-Za-z ]*(\[\])?$/);
const defaultSpec = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('value'), value: z.string().max(1000) }),
  z.object({ kind: z.literal('now') }),
]);
const columnSpec = z.object({
  name: newName,
  type: columnType,
  nullable: z.boolean(),
  primaryKey: z.boolean().default(false),
  autoIncrement: z.boolean().default(false),
  default: defaultSpec.optional(),
});
const object = { schema: z.string().min(1).optional(), name: existing };
const account = { username: newName, host: z.string().trim().min(1).max(255).optional() };
const password = z.string().min(8).max(128).refine((s) => !s.includes('\0'), 'password');

export const adminOpSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('createDatabase'), name: newName, collection: newName.optional() }),
  z.object({ kind: z.literal('dropDatabase'), name: existing }),
  z.object({
    kind: z.literal('createTable'), ...object, name: newName, columns: z.array(columnSpec).max(200),
    options: z.object({
      capped: z.object({ size: z.number().int().min(1), max: z.number().int().min(1).optional() }).optional(),
      timeseries: z.object({
        timeField: existing, metaField: existing.optional(), granularity: z.enum(GRANULARITIES).optional(), expireAfterSeconds: z.number().int().min(1).optional(),
      }).optional(),
      validator: z.string().max(100_000).optional(),
      gridfs: z.boolean().optional(),
    }).optional(),
  }),
  z.object({
    kind: z.literal('setValidation'), ...object, validator: z.string().trim().min(1).max(100_000),
    level: z.enum(VALIDATION_LEVELS), action: z.enum(VALIDATION_ACTIONS),
  }),
  z.object({ kind: z.literal('renameTable'), ...object, to: newName }),
  z.object({ kind: z.literal('truncateTable'), ...object }),
  z.object({ kind: z.literal('dropTable'), ...object }),
  z.object({ kind: z.literal('dropView'), ...object }),
  z.object({ kind: z.literal('addColumn'), ...object, column: columnSpec }),
  z.object({
    kind: z.literal('alterColumn'), ...object, column: existing,
    type: columnType.optional(), nullable: z.boolean().optional(), default: defaultSpec.nullable().optional(),
  }),
  z.object({ kind: z.literal('renameColumn'), ...object, column: existing, to: newName }),
  z.object({ kind: z.literal('dropColumn'), ...object, column: existing }),
  z.object({
    kind: z.literal('createIndex'), ...object, index: newName, unique: z.boolean(),
    columns: z.array(z.object({ name: existing, dir: z.enum(['asc', 'desc']) })).min(1).max(16),
    sparse: z.boolean().optional(), ttl: z.number().int().min(0).max(2_147_483_647).optional(), options: z.string().max(100_000).optional(),
  }),
  z.object({ kind: z.literal('updateView'), ...object, definition: z.string().trim().min(1).max(100_000), source: existing }),
  z.object({ kind: z.literal('dropIndex'), ...object, index: existing }),
  z.object({ kind: z.literal('createView'), ...object, name: newName, definition: z.string().trim().min(1).max(100_000), source: existing.optional() }),
  z.object({ kind: z.literal('createUser'), ...account, password }),
  z.object({ kind: z.literal('setPassword'), ...account, password }),
  z.object({ kind: z.literal('dropUser'), ...account }),
  z.object({ kind: z.literal('grant'), ...account, level: z.enum(GRANT_LEVELS) }),
  z.object({ kind: z.literal('revoke'), ...account }),
]);
export const adminSchema = z.object({ db: database, op: adminOpSchema, preview: z.boolean().default(false), confirm: z.string().optional() });
export const importSchema = target.extend({ format: z.enum(['csv', 'json']), content: z.string().min(1).max(IMPORT_MAX_SIZE) });

const text = (max = 512) => z.string().trim().max(max).default('');
const roleMapping = {
  defaultRole: z.enum(DEFAULT_ROLES).default('reader'),
  adminGroup: text(),
  editorGroup: text(),
  readerGroup: text(),
};
type Issues = { addIssue(issue: { code: 'custom'; path: string[]; message: string }): void };
/** Les champs ne sont exigés que lorsque le fournisseur est activé. */
function need(ctx: Issues, valid: unknown, path: string) {
  if (!valid) ctx.addIssue({ code: 'custom', path: [path], message: 'required' });
}

export const ldapSchema = z
  .object({
    enabled: z.boolean().default(false),
    url: text(),
    startTls: z.boolean().default(false),
    tlsVerify: z.boolean().default(true),
    bindDn: text(),
    /** Absent : le mot de passe enregistré est conservé. */
    bindPassword: z.string().max(512).optional(),
    baseDn: text(),
    userFilter: text().transform((v) => v || '(uid={{username}})'),
    groupBaseDn: text(),
    groupFilter: text().transform((v) => v || '(member={{dn}})'),
    ...roleMapping,
  })
  .superRefine((c, ctx) => {
    if (!c.enabled) return;
    need(ctx, /^ldaps?:\/\/[^/\s]+\/?$/i.test(c.url), 'url');
    need(ctx, c.baseDn, 'baseDn');
    need(ctx, c.userFilter.includes('{{username}}'), 'userFilter');
    need(ctx, !c.groupBaseDn || c.groupFilter.includes('{{dn}}') || c.groupFilter.includes('{{username}}'), 'groupFilter');
  });

export const oidcSchema = z
  .object({
    enabled: z.boolean().default(false),
    label: text(60).transform((v) => v || 'SSO'),
    issuer: text(),
    clientId: text(),
    clientSecret: z.string().max(512).optional(),
    publicUrl: text().transform((v) => v.replace(/\/+$/, '')),
    scopes: text().transform((v) => v || 'openid profile email'),
    groupsClaim: text(100).transform((v) => v || 'groups'),
    ...roleMapping,
  })
  .superRefine((c, ctx) => {
    if (!c.enabled) return;
    const web = /^https?:\/\/[^\s]+$/i;
    need(ctx, web.test(c.issuer), 'issuer');
    need(ctx, c.clientId, 'clientId');
    need(ctx, web.test(c.publicUrl), 'publicUrl');
  });

export const authSettingsSchema = z.object({ ldap: ldapSchema, oidc: oidcSchema });
export type AuthSettingsInput = z.input<typeof authSettingsSchema>;

export const aiSettingsSchema = z
  .object({
    enabled: z.boolean().default(false),
    provider: z.enum(AI_PROVIDERS).default('anthropic'),
    baseUrl: z.string().trim().max(500).regex(/^(https?:\/\/[^\s?#]+)?$/).default(''),
    model: z.string().trim().min(1).max(200).default(AI_DEFAULT_MODEL),
    /** Absent à la mise à jour : la clé enregistrée est conservée. */
    apiKey: z.string().max(500).optional(),
  })
  .superRefine((s, ctx) => {
    if (s.enabled && s.provider === 'openai' && !s.baseUrl) ctx.addIssue({ code: 'custom', path: ['baseUrl'], message: 'required' });
  });
export const assistantSchema = z.object({ db: database, question: z.string().trim().min(1).max(4000) });

const mongoFilter = z.string().max(100_000).default('');
const mongoSort = z.array(z.object({ field: z.string().min(1), dir: z.enum(['asc', 'desc']) })).max(8).default([]);
const mongoTarget = { db: z.string().min(1), name: z.string().min(1) };
export const mongoFindSchema = z.object({
  ...mongoTarget,
  filter: mongoFilter,
  sort: mongoSort,
  limit: z.number().int().min(1).max(500).default(50),
  offset: z.number().int().min(0).default(0),
  after: z.string().max(10_000).optional(),
});
const mongoKeys = z.array(z.object({ _id: z.string().max(10_000) })).min(1).max(MAX_SELECTION);
const selection = { filter: mongoFilter.optional(), keys: mongoKeys.optional() };
const bulkChange = z.object({
  op: z.enum(BULK_OPS),
  field: z.string().min(1).max(1024),
  to: z.string().min(1).max(1024).optional(),
  value: z.string().max(1_000_000).optional(),
  type: z.enum(CONVERT_TYPES).optional(),
});
export const mongoAffectedSchema = z.object({ ...mongoTarget, ...selection, change: bulkChange.optional() });
export const mongoJobSchema = mongoAffectedSchema.extend({
  /** Nombre annoncé par l'aperçu : la tâche est refusée s'il a changé. */
  expected: z.number().int().min(0),
  /** Nom de la collection retapé, exigé pour la supprimer en entier. */
  confirm: z.string().optional(),
});
export const mongoImportSchema = z.object({
  ...mongoTarget,
  format: z.enum(['json', 'ndjson', 'csv']).optional(),
  content: z.string().min(1).max(IMPORT_MAX_SIZE),
  stopOnError: z.boolean().default(true),
  preview: z.boolean().default(false),
});
const bucket = { db: database, name: existing };
const fileKey = z.object({ _id: z.string().max(10_000) });
export const gridfsListSchema = z.object({
  ...bucket, search: z.string().max(200).default(''), sort: z.enum(FILE_SORTS).default('uploadDate'), dir: z.enum(['asc', 'desc']).default('desc'),
  offset: z.coerce.number().int().min(0).default(0), limit: z.coerce.number().int().min(1).max(500).default(50),
});
export const gridfsUploadSchema = z.object({ ...bucket, filename: z.string().min(1).max(255) });
export const gridfsDownloadSchema = z.object({ ...bucket, id: z.string().max(10_000), preview: z.enum(['0', '1']).default('0') });
export const gridfsUpdateSchema = z.object({ ...bucket, key: fileKey, filename: z.string().min(1).max(255).optional(), metadata: z.string().max(100_000).optional() });
export const gridfsDeleteSchema = z.object({ ...bucket, keys: z.array(fileKey).min(1).max(MAX_SELECTION) });
export const gridfsOrphansSchema = z.object({ ...bucket, remove: z.boolean().default(false) });
const roleRefs = z.array(z.object({ role: existing, db: database })).max(100);
const accountName = { db: database, user: newName };
const roleName = { db: database, role: newName };
const accountPassword = z.string().min(8).max(128).refine((s) => !s.includes('\0'), 'password');
export const mongoAccountSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('createUser'), ...accountName, password: accountPassword, roles: roleRefs }),
  z.object({ kind: z.literal('updateUser'), ...accountName, password: accountPassword.optional(), roles: roleRefs.optional() }),
  z.object({ kind: z.literal('dropUser'), ...accountName }),
  z.object({ kind: z.literal('createRole'), ...roleName, roles: roleRefs, privileges: z.string().max(100_000) }),
  z.object({ kind: z.literal('updateRole'), ...roleName, roles: roleRefs, privileges: z.string().max(100_000) }),
  z.object({ kind: z.literal('dropRole'), ...roleName }),
]);
export const mongoExplainSchema = z.object({ ...mongoTarget, filter: mongoFilter, sort: mongoSort });
export const mongoCountSchema = z.object({ ...mongoTarget, filter: mongoFilter });
export const mongoExportSchema = z.object({ ...mongoTarget, filter: mongoFilter, sort: mongoSort, format: z.enum(['csv', 'json', 'ndjson']) });

const fieldPath = z.string().min(1).max(1024);
export const mongoModifySchema = z
  .object({ ...mongoTarget, keys: mongoKeys, set: z.object({ path: fieldPath, value: z.string().max(1_000_000) }).optional(), unset: fieldPath.optional() })
  .refine((m) => !!m.set !== (m.unset !== undefined), 'set');
export const mongoDeleteSchema = z.object({ ...mongoTarget, keys: mongoKeys });
export const trashListSchema = z.object({ ...mongoTarget, offset: z.coerce.number().int().min(0).default(0), limit: z.coerce.number().int().min(1).max(100).default(20) });
export const trashConfigSchema = z.object({ ...mongoTarget, days: z.number().int().min(0).max(TRASH_DAYS_MAX).nullable() });
export const trashRestoreSchema = z.object({ ...mongoTarget, keys: mongoKeys });
const databaseName = z.string().max(63).regex(/^[^/\\. "$*<>:|?\0]+$/);
export const mongoBackupSchema = z.object({ db: databaseName, gzip: z.enum(['0', '1']).default('0') });
/** `confirm` : nom de la base, exigé pour remplacer des collections. */
export const mongoRestoreSchema = z.object({ db: databaseName, replace: z.enum(['0', '1']).default('0'), confirm: z.string().optional() });
/** Sans `keys`, toute la corbeille : `confirm` reprend alors le nom de la collection. */
export const trashPurgeSchema = z.object({ ...mongoTarget, keys: mongoKeys.optional(), confirm: z.string().optional() });
const pipelineText = z.string().trim().min(1).max(100_000);
export const mongoAggregateSchema = z.object({
  ...mongoTarget,
  pipeline: pipelineText,
  limit: z.number().int().min(1).max(10_000).default(1000),
  /** Aperçu d'une étape : les écritures sont retirées et le résultat réduit. */
  preview: z.boolean().default(false),
});
export const mongoFilterSaveSchema = z.object({ ...mongoTarget, filter: pipelineText, label: z.string().trim().min(1).max(80).optional() });
export const mongoFavoriteSchema = z.object({ ...mongoTarget, pipeline: pipelineText, label: z.string().trim().min(1).max(80) });

const sqlDatabase = z.string().min(1).max(128);
/** `confirm` : nom de la base, exigé pour remplacer son contenu. */
export const sqlRestoreSchema = z.object({ db: sqlDatabase, replace: z.enum(['0', '1']).default('0'), confirm: z.string().optional() });
/** Chemin absolu d'un fichier `.bak` sur le serveur SQL (Linux, Windows ou partage réseau). */
export const MSSQL_BACKUP_FILE = /^(\/|[A-Za-z]:\\|\\\\)[^\0\r\n]*\.bak$/i;
/** Oracle : un objet `DIRECTORY` du serveur, puis un nom de fichier, sans chemin. */
export const ORACLE_BACKUP_FILE = /^([A-Za-z][\w$#]{0,127}):([\p{L}\p{N}_][\p{L}\p{N}_. -]{0,190}\.dmp)$/iu;
const serverFile = z.string().max(330).refine((f) => MSSQL_BACKUP_FILE.test(f) || ORACLE_BACKUP_FILE.test(f), 'path');
export const serverBackupSchema = z.object({ db: sqlDatabase, path: serverFile });
export const serverRestoreSchema = serverBackupSchema.extend({ replace: z.boolean().default(false), confirm: z.string().optional() });
