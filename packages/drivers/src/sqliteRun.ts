import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { DataError, type RawSet, type RawValue } from './types';

/**
 * Instructions admises. ATTACH, DETACH et VACUUM sont exclues : elles donneraient accès à
 * d'autres fichiers du serveur, dont la configuration d'OlogicDB.
 */
const ALLOWED = new Set(['select', 'with', 'values', 'explain', 'pragma', 'insert', 'update', 'delete', 'replace', 'create', 'drop', 'alter', 'reindex', 'analyze']);

export function assertAllowed(sql: string) {
  const start = sql.replace(/^(\s+|--[^\n]*(\n|$)|\/\*[\s\S]*?\*\/)+/, '');
  const word = /^[a-z]+/i.exec(start)?.[0].toLowerCase();
  if (!word || !ALLOWED.has(word)) throw new DataError('forbidden_statement', word);
}

// better-sqlite3 est synchrone et non interruptible : la requête s'exécute dans un processus jetable.
const CHILD = `
let input = '';
process.stdin.on('data', (d) => (input += d)).on('end', () => {
  const { driver, file, readonly, sql, maxRows } = JSON.parse(input);
  const out = (v) => process.stdout.write(JSON.stringify(v));
  try {
    const db = new (require(driver))(file, { readonly, fileMustExist: true });
    const statement = db.prepare(sql).safeIntegers(true);
    const value = (v) =>
      typeof v === 'bigint' ? (Number.isSafeInteger(Number(v)) ? Number(v) : String(v))
      : Buffer.isBuffer(v) ? { b: v.toString('base64') } : v;
    if (!statement.reader) return out({ columns: [], rows: [], truncated: false, affected: statement.run().changes });
    const columns = statement.columns().map((c) => c.name);
    const rows = [];
    let truncated = false;
    for (const row of statement.raw(true).iterate()) {
      if (rows.length === maxRows) { truncated = true; break; }
      rows.push(row.map(value));
    }
    out({ columns, rows, truncated });
  } catch (err) {
    out({ error: err.message });
  }
});
`;

interface Job {
  file: string;
  readonly: boolean;
  sql: string;
  maxRows: number;
}
type Output = Omit<RawSet, 'rows'> & { rows: (RawValue | { b: string })[][]; error?: string };

/**
 * Environnement vide : la clé maître d'OlogicDB n'a rien à faire dans un processus de requête.
 * Sous Electron, l'exécutable est l'application : sans cette variable, il en ouvrirait une seconde.
 */
export const childEnvironment = (): NodeJS.ProcessEnv => (process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {});

export async function runSqlite(job: Job, timeoutMs: number, signal?: AbortSignal): Promise<RawSet[]> {
  assertAllowed(job.sql);
  if (signal?.aborted) throw new DataError('cancelled');
  const driver = createRequire(import.meta.url).resolve('better-sqlite3');

  const output = await new Promise<Output>((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', CHILD], { env: childEnvironment(), stdio: ['pipe', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    let errors = '';
    let timedOut = false;
    const timer = setTimeout(() => ((timedOut = true), child.kill('SIGKILL')), timeoutMs);
    const abort = () => child.kill('SIGKILL');
    signal?.addEventListener('abort', abort, { once: true });
    child.stdout.on('data', (d: Buffer) => out.push(d));
    child.stderr.on('data', (d: Buffer) => (errors += d));
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (signal?.aborted) return reject(new DataError('cancelled'));
      if (timedOut) return reject(new Error(`Query timeout (${timeoutMs / 1000} s)`));
      if (code !== 0) return reject(new Error(errors.slice(-500) || `exit ${code}`));
      resolve(JSON.parse(Buffer.concat(out).toString('utf8')) as Output);
    });
    child.stdin.end(JSON.stringify({ ...job, driver }));
  });

  if (output.error) throw new Error(output.error);
  return [{ ...output, rows: output.rows.map((row) => row.map((v) => (v && typeof v === 'object' && 'b' in v ? Buffer.from(v.b, 'base64') : (v as RawValue)))) }];
}
