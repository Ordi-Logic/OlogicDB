// Serveur des parcours navigateur : celui d'OlogicDB, avec la clé de vérification des tests et sans envoi.
import { loadEnv } from '../apps/server/src/env';
import { startServer } from '../apps/server/src/start';
import { testPublicKey } from './license';

await startServer(loadEnv(), {
  host: '127.0.0.1', port: Number(process.env.PORT), logger: true, token: process.env.OLOGICDB_SETUP_TOKEN, license: { publicKey: testPublicKey },
});
