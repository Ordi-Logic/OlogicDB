import { spawn, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import { cancellable } from './run';
import type { Exec, Result } from './sql';
import { childEnvironment } from './sqliteRun';

/*
 * better-sqlite3 est synchrone : dans le serveur, une requête longue le figerait pour tout le monde.
 * Chaque session s'exécute dans un autre processus, qu'on tue au-delà du délai ou à l'abandon.
 * Son démarrage prenant une centaine de millisecondes, il resservira à la session suivante.
 * (Un « worker » ne conviendrait pas : `terminate` attend la fin de l'appel natif en cours.)
 */
const CHILD = `
let db;
process.on('message', (message) => {
  try {
    if (message.close) {
      db?.close();
      db = undefined;
      return process.send({ rows: [], affected: 0 });
    }
    if (message.driver) {
      db = new (require(message.driver))(message.file, { readonly: message.readonly, fileMustExist: true });
      return process.send({ rows: [], affected: 0 });
    }
    const statement = db.prepare(message.sql).safeIntegers(true);
    process.send(statement.reader
      ? { rows: statement.all(...message.params), affected: 0 }
      : { rows: [], affected: statement.run(...message.params).changes });
  } catch (err) {
    process.send({ error: err.message });
  }
});
process.on('disconnect', () => process.exit(0));
`;

export interface SqliteTarget {
  file: string;
  readonly: boolean;
  /** Durée maximale de chaque instruction. */
  timeoutMs: number;
  /** Interrompt la session. */
  signal?: AbortSignal;
}

/** Processus en attente : leur nombre et leur durée de vie restent faibles, chacun occupant sa mémoire. */
const IDLE_MAX = 2;
const IDLE_MS = 5 * 60_000;

interface Worker {
  child: ChildProcess;
  errors: string;
  timer?: NodeJS.Timeout;
}
const idle: Worker[] = [];

const alive = ({ child }: Worker) => child.connected && child.exitCode === null && child.signalCode === null;

function start(): Worker {
  // `advanced` : les grands entiers et les binaires passent sans conversion.
  const child = spawn(process.execPath, ['-e', CHILD], { env: childEnvironment(), stdio: ['ignore', 'ignore', 'pipe', 'ipc'], serialization: 'advanced' });
  const worker: Worker = { child, errors: '' };
  child.stderr!.on('data', (d: Buffer) => (worker.errors = (worker.errors + d).slice(-500)));
  child.on('error', () => {}); // rapportée par l'instruction en cours
  // Il ne retient pas l'arrêt du serveur : chaque attente d'une réponse a sa propre minuterie.
  child.unref();
  child.channel?.unref();
  (child.stderr as unknown as { unref(): void }).unref();
  return worker;
}

function take(): Worker {
  for (let worker = idle.pop(); worker; worker = idle.pop()) {
    clearTimeout(worker.timer);
    if (alive(worker)) return worker;
  }
  return start();
}

/** Garde le processus pour la session suivante, ou le laisse s'arrêter. */
function keep(worker: Worker) {
  if (idle.length >= IDLE_MAX) return worker.child.disconnect();
  worker.timer = setTimeout(() => {
    idle.splice(idle.indexOf(worker), 1);
    if (worker.child.connected) worker.child.disconnect();
  }, IDLE_MS).unref();
  idle.push(worker);
}

/** Envoie un message au processus et attend sa réponse. */
function ask(worker: Worker, message: object, timeoutMs: number): Promise<Result> {
  const { child } = worker;
  return new Promise((resolve, reject) => {
    let timedOut = false;
    const timer = setTimeout(() => ((timedOut = true), child.kill('SIGKILL')), timeoutMs);
    const settle = (done: () => void) => {
      clearTimeout(timer);
      child.off('message', answered).off('exit', stopped).off('error', failed);
      done();
    };
    const answered = (reply: Result & { error?: string }) => settle(() => (reply.error === undefined ? resolve(reply) : reject(new Error(reply.error))));
    const stopped = (code: number | null) =>
      settle(() => reject(new Error(timedOut ? `Query timeout (${timeoutMs / 1000} s)` : worker.errors || `exit ${code}`)));
    const failed = (err: Error) => settle(() => reject(err));
    child.on('message', answered).once('exit', stopped).once('error', failed);
    if (child.exitCode !== null || child.signalCode !== null) return stopped(child.exitCode);
    child.send(message, (err) => err && failed(err));
  });
}

export async function sqliteSession<T>(target: SqliteTarget, fn: (exec: Exec) => Promise<T>): Promise<T> {
  const { file, readonly, timeoutMs, signal } = target;
  const driver = createRequire(import.meta.url).resolve('better-sqlite3');
  const worker = take();
  const send = (message: object) => ask(worker, message, timeoutMs);
  try {
    return await cancellable(signal, () => worker.child.kill('SIGKILL'), async () => {
      await send({ driver, file, readonly });
      return fn((sql, params = []) =>
        // SQLite ne connaît pas le type booléen.
        send({ sql, params: params.map((p) => (typeof p === 'boolean' ? Number(p) : p)) }),
      );
    });
  } finally {
    // La base est fermée avant le retour : une transaction en cours est annulée, le fichier libéré.
    if (alive(worker) && !worker.child.killed && (await send({ close: true }).then(() => true, () => false))) keep(worker);
    else {
      worker.child.kill('SIGKILL');
      await exited(worker.child);
      // Tué en pleine écriture, il laisse un journal que seul un accès en écriture sait rejouer.
      if (!readonly) await sqliteSession({ file, readonly: false, timeoutMs }, (exec) => exec('select count(*) from sqlite_schema')).catch(() => {});
    }
  }
}

/** `exit` et non `close`, que Node n'émet pas quand le parent a fermé le canal IPC. */
function exited(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  child.ref();
  return new Promise((resolve) => child.once('exit', () => resolve()).once('error', () => resolve()));
}
