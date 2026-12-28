import { randomUUID } from 'node:crypto';
import type { Language, Role, RoleMapping } from '@ologicdb/shared';
import type { AppContext } from '../context';
import { HttpError } from '../errors';
import type { StoredUser } from '../store';

export interface ExternalIdentity {
  source: 'ldap' | 'oidc';
  externalId: string;
  username: string;
  groups: string[];
}

/** Un groupe se désigne par son nom complet (DN) ou par son premier composant (cn=…). */
export function memberOf(groups: string[], wanted: string): boolean {
  const target = wanted.toLowerCase();
  return !!target && groups.some((g) => g.toLowerCase() === target || /^[^=,]+=([^,]+)/.exec(g)?.[1]?.toLowerCase() === target);
}

/** `managed` : des groupes sont configurés, le rôle les suit à chaque connexion. */
export function resolveRole(mapping: RoleMapping, groups: string[]): { role: Role | null; managed: boolean } {
  const configured: [string, Role][] = [
    [mapping.adminGroup, 'admin'],
    [mapping.editorGroup, 'editor'],
    [mapping.readerGroup, 'reader'],
  ];
  const managed = configured.some(([group]) => group);
  const fallback = mapping.defaultRole === 'none' ? null : mapping.defaultRole;
  return { role: configured.find(([group]) => memberOf(groups, group))?.[1] ?? fallback, managed };
}

/**
 * Retrouve ou crée le compte d'une identité externe. Le rattachement se fait par l'identifiant
 * externe, jamais par le nom : un homonyme ne peut pas reprendre un compte existant.
 */
export async function provision(ctx: AppContext, identity: ExternalIdentity, mapping: RoleMapping, language: Language): Promise<StoredUser> {
  const { role, managed } = resolveRole(mapping, identity.groups);
  const existing = (await ctx.repo().listUsers()).find((u) => u.source === identity.source && u.externalId === identity.externalId);
  if (existing) {
    if (existing.disabled) throw new HttpError(403, 'account_disabled');
    if (!managed) return existing;
    if (!role) throw new HttpError(403, 'account_not_allowed');
    if (role === existing.role) return existing;
    const updated = { ...existing, role };
    await ctx.repo().updateUser(updated);
    return updated;
  }
  if (!role) throw new HttpError(403, 'account_not_allowed');
  // eslint-disable-next-line no-control-regex
  const username = identity.username.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 200);
  if (!username) throw new HttpError(403, 'account_not_allowed');
  const user: StoredUser = {
    id: randomUUID(), username, role, source: identity.source, externalId: identity.externalId,
    disabled: false, language, theme: 'system', passwordHash: null,
  };
  // Lève DuplicateError si le nom appartient déjà à un autre compte.
  await ctx.repo().createUser(user);
  return user;
}
