import type { ChildProcess } from 'node:child_process';
import { Readable } from 'node:stream';
import { DataError } from './types';

/* Outils de sauvegarde externes : leur environnement, leur journal, leur fin et leur sortie. */

/** Les outils n'ont pas à connaître l'environnement d'OlogicDB, qui porte sa clé maître. */
export const environment = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  PATH: process.env.PATH,
  ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
  ...extra,
});

export const RESTORE_TIMEOUT_MS = 30 * 60_000;

/** Fin du journal d'un outil, sans identifiants. */
export function journal(child: ChildProcess) {
  let text = '';
  child.stderr!.setEncoding('utf8').on('data', (chunk: string) => {
    text = (text + chunk).slice(-8000);
  });
  return {
    text: () => text.replace(/(mongodb(?:\+srv)?:\/\/)\S*@/gi, '$1***@'),
    error() {
      const lines = this.text().trim().split('\n');
      return (lines.findLast((l) => /fail|error/i.test(l)) ?? lines.at(-1) ?? '').replace(/^\S+\t/, '');
    },
  };
}

export const exit = (child: ChildProcess) =>
  new Promise<number>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => resolve(code ?? 1));
  });

/** Sortie standard d'un outil. Un échec immédiat donne une erreur, un échec en route coupe le flux. */
export async function toolOutput(child: ChildProcess, dispose: () => Promise<void>): Promise<Readable> {
  const log = journal(child);
  const done = exit(child);
  done.catch(() => {});
  const output = child.stdout![Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  const stop = async () => {
    child.kill();
    await dispose();
  };
  // Un échec immédiat (droits, serveur injoignable) doit donner une erreur, pas un fichier vide.
  let first: IteratorResult<Buffer>;
  try {
    first = await output.next();
    if (first.done && (await done) !== 0) throw new DataError('tool_failed', log.error());
  } catch (err) {
    await stop();
    throw err;
  }
  // Il a été lu : inutile de le garder le temps du téléchargement.
  await dispose();
  async function* body() {
    try {
      for (let next = first; !next.done; next = await output.next()) yield next.value;
      // Interrompue en cours de route, l'archive ne doit pas passer pour complète.
      if ((await done) !== 0) throw new DataError('tool_failed', log.error());
    } finally {
      await stop();
    }
  }
  const stream = Readable.from(body());
  stream.once('close', () => void stop());
  return stream;
}
