import { randomBytes } from 'node:crypto';
import { buildApp } from './app';
import { createContext } from './context';
import { createVault, loadKey } from './crypto';
import { loadEnv } from './env';
import { openStore, readBootstrap } from './store';

const env = loadEnv();
const vault = createVault(loadKey(env.dataDir, env.secret));
const choice = readBootstrap(env.dataDir, vault);
const store = choice ? await openStore(env.dataDir, choice) : null;
const setupToken = store ? null : (process.env.OLOGICDB_SETUP_TOKEN ?? randomBytes(18).toString('base64url'));

const app = await buildApp(createContext(env, vault, store, setupToken), { logger: true });
await app.listen({ host: process.env.HOST ?? '127.0.0.1', port: Number(process.env.PORT ?? 3300) });

if (setupToken) console.log(`\n  OlogicDB — jeton d'installation : ${setupToken}\n`);
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void app.close().then(() => process.exit(0)));
