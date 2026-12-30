// Format des clés d'OlogicLicensing : <PRÉFIXE>.<contenu base64url>.<signature Ed25519> ; le préfixe est signé.
// La vérification est locale : aucun serveur n'est consulté.
import { createPublicKey, verify, type KeyObject } from 'node:crypto';
import { z } from 'zod';

export const KEY_PREFIX = 'OLOGICDB-V1';
export const MAX_KEY_LENGTH = 4096;

/** Clé publique du logiciel « ologicdb » dans OlogicLicensing. */
const PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAiBhIxsGe2TDYj4UEtF1tySpNUUOQqYBwG47xWPpwVns=
-----END PUBLIC KEY-----`;
export const officialPublicKey = (): KeyObject => createPublicKey(PUBLIC_KEY_PEM);

const date = z.string().max(40).refine((v) => Number.isFinite(Date.parse(v)));
const payloadSchema = z.object({
  licenseId: z.string().max(64),
  licensedTo: z.string().min(1).max(200),
  tier: z.string().max(40),
  issuedAt: date,
  expiresAt: date.nullable().default(null),
  supportUntil: date.nullable().default(null),
});
export type Payload = z.infer<typeof payloadSchema>;

/** Contenu d'une clé dont la signature est valide, sinon `null`. */
export function readKey(key: string, publicKey: KeyObject | null): Payload | null {
  const text = key.trim();
  const parts = text.split('.');
  if (!publicKey || text.length > MAX_KEY_LENGTH || parts.length !== 3 || parts[0] !== KEY_PREFIX) return null;
  if (!parts.slice(1).every((p) => /^[A-Za-z0-9_-]+$/.test(p))) return null;
  try {
    if (!verify(null, Buffer.from(`${KEY_PREFIX}.${parts[1]}`), publicKey, Buffer.from(parts[2]!, 'base64url'))) return null;
    return payloadSchema.parse(JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8')));
  } catch {
    return null;
  }
}
