// Paire de clés réservée aux tests : la version distribuée ne la reconnaît pas.
import { createPrivateKey, createPublicKey, sign } from 'node:crypto';

const privateKey = createPrivateKey(`-----BEGIN PRIVATE KEY-----
MC4CAQAwBQYDK2VwBCIEIGBg1187tnXHHe+TSmBcdm4drJxq9WDqFcZZ58UWBMHq
-----END PRIVATE KEY-----
`);
export const testPublicKey = createPublicKey(privateKey);

export function testLicense(fields: Record<string, unknown> = {}, prefix = 'OLOGICDB-V1') {
  const payload = {
    licenseId: 'b4c9a1f0-0000-4000-8000-000000000001', licensedTo: 'Essais', tier: 'pro', maxInstances: 1, features: [],
    issuedAt: '2026-01-01T00:00:00.000Z', expiresAt: null, supportUntil: '2099-01-01T00:00:00.000Z', ...fields,
  };
  const body = `${prefix}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}`;
  return `${body}.${sign(null, Buffer.from(body), privateKey).toString('base64url')}`;
}
