import type { Document } from 'mongodb';
import { SYSTEM_DATABASES, type AdminOp, type DbUser, type CollectionOptions, type GrantLevel } from '@ologicdb/shared/model';
import { DataError, type AdminAccess, type DocumentUser, type ImportRow } from '../types';
import type { Run } from './client';
import { parse, parseValue, stringify } from './ejson';
import { assertSafe, NO_RIGHTS } from './guard';
import { renameTrash } from './trash';

const ROLES: Record<GrantLevel, string> = { read: 'read', write: 'readWrite', all: 'dbOwner' };
const BATCH = 1000;

interface Step {
  database: string;
  command: Document;
  shown?: Document;
}

/** Une vue ne peut ni écrire ni, pour qui n'est pas administrateur, exécuter du code. */
function parsePipeline(text: string, rights: DocumentUser): Document[] {
  let value: unknown;
  try {
    value = parse(text);
  } catch (err) {
    throw new DataError('invalid_document', (err as Error).message);
  }
  if (!Array.isArray(value)) throw new DataError('invalid_document', 'pipeline');
  assertSafe(value, { ...rights, write: false });
  return value as Document[];
}

/** Options d'index saisies en JSON ; les clés et le nom viennent du formulaire. */
function indexOptions(text: string | undefined, rights: DocumentUser): Document {
  if (!text?.trim()) return {};
  let value: unknown;
  try {
    value = parse(text);
  } catch (err) {
    throw new DataError('invalid_document', (err as Error).message);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value) || 'key' in value || 'name' in value) throw new DataError('invalid_document', 'options');
  assertSafe(value, rights);
  return value as Document;
}

/** Règle de validation saisie en JSON ; `{}` la retire. */
function parseValidator(text: string, rights: DocumentUser): Document {
  let value: unknown;
  try {
    value = parse(text);
  } catch (err) {
    throw new DataError('invalid_document', (err as Error).message);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value) || '_bsontype' in value) throw new DataError('invalid_document', 'validator');
  assertSafe(value, rights);
  return value as Document;
}

function createCollection(database: string, name: string, options: CollectionOptions, rights: DocumentUser): Step[] {
  const step = (command: Document): Step => ({ database, command });
  if (options.gridfs) {
    // Comme le crée le pilote au premier envoi.
    return [
      step({ create: `${name}.files` }),
      step({ create: `${name}.chunks` }),
      step({ createIndexes: `${name}.files`, indexes: [{ key: { filename: 1, uploadDate: 1 }, name: 'filename_1_uploadDate_1' }] }),
      step({ createIndexes: `${name}.chunks`, indexes: [{ key: { files_id: 1, n: 1 }, name: 'files_id_1_n_1', unique: true }] }),
    ];
  }
  const { capped, timeseries, validator } = options;
  const { expireAfterSeconds, ...series } = timeseries ?? {};
  return [step({
    create: name,
    ...(capped ? { capped: true, size: capped.size, ...(capped.max ? { max: capped.max } : {}) } : {}),
    ...(timeseries ? { timeseries: series, ...(expireAfterSeconds ? { expireAfterSeconds } : {}) } : {}),
    ...(validator?.trim() ? { validator: parseValidator(validator, rights) } : {}),
  })];
}

/** Toutes les opérations sont des commandes du serveur : l'aperçu est exactement ce qui sera envoyé. */
function commands(database: string, authDb: string, op: AdminOp, rights: DocumentUser): Step[] {
  const here = (command: Document): Step[] => [{ database, command }];
  const users = (command: Document, shown?: Document): Step => ({ database: authDb, command, shown });
  const secret = (command: Document) => users(command, { ...command, pwd: '***' });

  switch (op.kind) {
    case 'createDatabase':
      if (!op.collection) throw new DataError('unsupported_operation', 'collection');
      return [{ database: op.name, command: { create: op.collection } }];
    case 'dropDatabase':
      if (SYSTEM_DATABASES.includes(op.name)) throw new DataError('forbidden_statement', op.name);
      return [{ database: op.name, command: { dropDatabase: 1 } }];
    case 'createTable':
      return createCollection(database, op.name, op.options ?? {}, rights);
    case 'setValidation':
      return here({ collMod: op.name, validator: parseValidator(op.validator, rights), validationLevel: op.level, validationAction: op.action });
    case 'dropTable':
    case 'dropView':
      return here({ drop: op.name });
    case 'truncateTable':
      return here({ delete: op.name, deletes: [{ q: {}, limit: 0 }] });
    case 'renameTable':
      return [{ database: 'admin', command: { renameCollection: `${database}.${op.name}`, to: `${database}.${op.to}` } }];
    case 'createIndex':
      return here({
        createIndexes: op.name,
        indexes: [{
          ...indexOptions(op.options, rights),
          name: op.index,
          key: Object.fromEntries(op.columns.map((c) => [c.name, c.dir === 'asc' ? 1 : -1])),
          unique: op.unique,
          ...(op.sparse ? { sparse: true } : {}),
          ...(op.ttl === undefined ? {} : { expireAfterSeconds: op.ttl }),
        }],
      });
    case 'dropIndex':
      // `*` les supprimerait tous.
      if (op.index === '_id_' || op.index === '*') throw new DataError('forbidden_statement', op.index);
      return here({ dropIndexes: op.name, index: op.index });
    case 'createView':
      if (!op.source) throw new DataError('unsupported_operation', 'source');
      return here({ create: op.name, viewOn: op.source, pipeline: parsePipeline(op.definition, rights) });
    case 'updateView':
      return here({ collMod: op.name, viewOn: op.source, pipeline: parsePipeline(op.definition, rights) });
    case 'createUser':
      return [secret({ createUser: op.username, pwd: op.password, roles: [] })];
    case 'setPassword':
      return [secret({ updateUser: op.username, pwd: op.password })];
    case 'dropUser':
      return [users({ dropUser: op.username })];
    case 'grant':
    case 'revoke': {
      const roles = Object.values(ROLES).map((role) => ({ role, db: database }));
      const revoke = users({ revokeRolesFromUser: op.username, roles });
      return op.kind === 'revoke' ? [revoke] : [revoke, users({ grantRolesToUser: op.username, roles: [{ role: ROLES[op.level], db: database }] })];
    }
    default:
      throw new DataError('unsupported_operation', op.kind);
  }
}

/** Date et heure avec fuseau, telle qu'un export l'écrirait. */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;
const csvValue = (column: string, text: string) => (ISO_DATE.test(text) && !Number.isNaN(Date.parse(text)) ? new Date(text) : parseValue(column, text));

export function toDocument(row: ImportRow, index: number): Document {
  if (!('document' in row) || typeof row.document !== 'string') {
    // CSV : chaque texte est interprété comme une valeur de filtre ; les vides sont omis.
    return Object.fromEntries(
      Object.entries(row).flatMap(([k, v]) => (v === null ? [] : [[k, typeof v === 'string' ? csvValue(k, v) : v]])),
    );
  }
  try {
    const doc = parse(row.document) as Document;
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('object expected');
    return doc;
  } catch (err) {
    throw new DataError('invalid_import', `${index + 1} : ${(err as Error).message}`);
  }
}

export function mongoAdmin(run: Run, authDb: string): AdminAccess {
  return {
    async planAdmin(database, op, rights = NO_RIGHTS) {
      const steps = commands(database, authDb, op, rights);
      return {
        statements: steps.map((s) => `// ${s.database}\n${stringify(s.shown ?? s.command)}`),
        execute: () =>
          run(async (c) => {
            for (const { database: target, command } of steps) await c.db(target).command(command);
            if (op.kind === 'renameTable') {
              await renameTrash(c.db(database), op.name, op.to).catch((err: { code?: number }) => {
                // Sans accès à la corbeille (13 : non autorisé), le renommage reste acquis.
                if (err.code !== 13) throw err;
              });
            }
          }),
      };
    },

    listUsers: () =>
      run(async (c) => {
        const { users } = await c.db(authDb).command({ usersInfo: 1 });
        return (users as { user: string; roles: { role: string; db: string }[] }[])
          .map((u): DbUser => ({ username: u.user, details: u.roles.map((r) => `${r.role}@${r.db}`).join(', ') }))
          .sort((a, b) => a.username.localeCompare(b.username));
      }),

    importRows: ({ database, name }, rows) => {
      // Tout est lu avant d'écrire : un fichier mal formé n'insère rien.
      const documents = rows.map(toDocument);
      return run(async (c) => {
        let done = 0;
        for (let i = 0; i < documents.length; i += BATCH) {
          try {
            done += (await c.db(database).collection(name).insertMany(documents.slice(i, i + BATCH))).insertedCount;
          } catch (err) {
            const e = err as Error & { result?: { insertedCount?: number } };
            done += e.result?.insertedCount ?? 0;
            // Sans jeu de répliques, MongoDB n'a pas de transaction : on dit ce qui est déjà écrit.
            throw new DataError('invalid_import', `${done} inserted : ${e.message}`);
          }
        }
        return done;
      });
    },
  };
}
