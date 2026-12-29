import { existsSync } from 'node:fs';
import path from 'node:path';
import { loadEnv, ROOT } from './env';
import { startServer } from './start';

// Les variables déjà définies dans l'environnement l'emportent sur celles du fichier.
const envFile = path.join(ROOT, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const { app, setupToken } = await startServer(loadEnv(), {
  host: process.env.HOST ?? '127.0.0.1',
  port: Number(process.env.PORT ?? 3300),
  logger: true,
  token: process.env.OLOGICDB_SETUP_TOKEN,
});

if (setupToken) console.log(`\n  OlogicDB — jeton d'installation : ${setupToken}\n`);
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void app.close().then(() => process.exit(0)));
