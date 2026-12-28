import type { Document } from 'mongodb';
import { SYSTEM_DATABASES, type AdminOp, type DbUser, type GrantLevel } from '@ologicdb/shared/model';
import { DataError, type AdminAccess, type DocumentUser, type ImportRow } from '../types';
import type { Run } from './client';
import { parse, parseValue, stringify } from './ejson';
import { assertSafe, NO_RIGHTS } from './guard';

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
      return here({ create: op.name });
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

function toDocument(row: ImportRow, index: number): Document {
  if (!('document' in row) || typeof row.document !== 'string') {
    // CSV : chaque texte est interprété comme une valeur de filtre ; les vides sont omis.
    return Object.fromEntries(
      Object.entries(row).flatMap(([k, v]) => (v === null ? [] : [[k, typeof v === 'string' ? parseValue(k, v) : v]])),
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
