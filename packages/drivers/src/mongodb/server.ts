import type { Document } from 'mongodb';
import type { MongoAccount, MongoAccountOp, MongoOperation, MongoRole, MongoServerStatus } from '@ologicdb/shared/model';
import { DataError, type DocumentAccess } from '../types';
import type { Run } from './client';
import { parse, stringify } from './ejson';

const COMMAND_MAX = 500;

type Server = Pick<DocumentAccess, 'serverStatus' | 'operations' | 'killOperation' | 'accounts' | 'roles' | 'manageAccount'>;

/** La commande qui réalise une opération sur les comptes ; les mots de passe ne sortent pas d'ici. */
function accountCommand(op: MongoAccountOp): Document {
  const privileges = (text: string) => {
    let value: unknown;
    try {
      value = parse(text.trim() || '[]');
    } catch (err) {
      throw new DataError('invalid_document', (err as Error).message);
    }
    if (!Array.isArray(value)) throw new DataError('invalid_document', 'privileges');
    return value as Document[];
  };
  switch (op.kind) {
    case 'createUser':
      return { createUser: op.user, pwd: op.password, roles: op.roles };
    case 'updateUser':
      return { updateUser: op.user, ...(op.password ? { pwd: op.password } : {}), ...(op.roles ? { roles: op.roles } : {}) };
    case 'dropUser':
      return { dropUser: op.user };
    case 'createRole':
      return { createRole: op.role, privileges: privileges(op.privileges), roles: op.roles };
    case 'updateRole':
      return { updateRole: op.role, privileges: privileges(op.privileges), roles: op.roles };
    case 'dropRole':
      return { dropRole: op.role };
  }
}

export function mongoServer(run: Run): Server {
  return {
    serverStatus: () =>
      run(async (c): Promise<MongoServerStatus> => {
        const admin = c.db('admin');
        const hello = await admin.command({ hello: 1 });
        const status = await admin.command({ serverStatus: 1 });
        const counters = Object.entries(status.opcounters as Record<string, unknown>).filter(([, v]) => typeof v !== 'object');
        const cache = (status.wiredTiger as Document | undefined)?.cache as Document | undefined;
        const resident = (status.mem as Document | undefined)?.resident;
        return {
          version: String(status.version),
          host: String(status.host),
          topology: hello.msg === 'isdbgrid' ? 'sharded' : hello.setName ? 'replicaSet' : 'standalone',
          ...(hello.setName ? { setName: String(hello.setName) } : {}),
          uptime: Number(status.uptime),
          connections: { current: Number(status.connections.current), available: Number(status.connections.available) },
          operations: Object.fromEntries(counters.map(([k, v]) => [k, Number(v)])),
          network: { bytesIn: Number(status.network.bytesIn), bytesOut: Number(status.network.bytesOut) },
          memory: resident === undefined ? null : Number(resident) * 1024 * 1024,
          cache: cache ? { used: Number(cache['bytes currently in the cache']), max: Number(cache['maximum bytes configured']) } : null,
        };
      }),

    operations: () =>
      run(async (c) => {
        const list = await c.db('admin').aggregate([{ $currentOp: { allUsers: true, idleConnections: false } }]).toArray();
        return list
          // La requête qui liste les opérations n'a pas d'intérêt.
          .filter((o) => o.opid !== undefined && !(o.command as Document | undefined)?.pipeline?.[0]?.$currentOp)
          .map((o): MongoOperation => ({
            id: String(o.opid),
            op: String(o.op ?? ''),
            namespace: String(o.ns ?? ''),
            seconds: Number(o.secs_running ?? 0),
            client: String(o.client ?? o.client_s ?? ''),
            command: stringify(o.command ?? {}, 0).slice(0, COMMAND_MAX),
          }))
          .sort((a, b) => b.seconds - a.seconds);
      }),

    killOperation: (id) =>
      run(async (c) => {
        // Un nombre, ou `shard:nombre` sur un cluster.
        await c.db('admin').command({ killOp: 1, op: /^-?\d+$/.test(id) ? Number(id) : id });
      }),

    accounts: () =>
      run(async (c) => {
        const { users } = await c.db('admin').command({ usersInfo: { forAllDBs: true } });
        return (users as MongoAccount[])
          .map(({ user, db, roles }) => ({ user, db, roles: roles.map(({ role, db: on }) => ({ role, db: on })) }))
          .sort((a, b) => a.db.localeCompare(b.db) || a.user.localeCompare(b.user));
      }),

    roles: (database) =>
      run(async (c) => {
        const { roles } = await c.db(database).command({ rolesInfo: 1, showBuiltinRoles: true, showPrivileges: true });
        return (roles as { role: string; db: string; isBuiltin: boolean; roles: { role: string; db: string }[]; privileges: Document[] }[])
          .map((r): MongoRole => ({
            role: r.role,
            db: r.db,
            builtin: r.isBuiltin,
            roles: r.roles.map(({ role, db }) => ({ role, db })),
            privileges: stringify(r.privileges),
          }))
          .sort((a, b) => Number(a.builtin) - Number(b.builtin) || a.role.localeCompare(b.role));
      }),

    manageAccount: async (op) => {
      const command = accountCommand(op);
      await run(async (c) => {
        await c.db(op.db).command(command);
      });
    },
  };
}
