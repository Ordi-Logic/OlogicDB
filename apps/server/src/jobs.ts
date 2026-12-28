import { randomUUID } from 'node:crypto';
import type { MongoJob } from '@ologicdb/shared';

const KEEP_MS = 60 * 60_000;

interface Entry {
  userId: string;
  job: MongoJob;
  controller: AbortController;
}

/** Tâches de fond, en mémoire : un redémarrage du serveur les interrompt. */
export function createJobs() {
  const jobs = new Map<string, Entry>();
  const owned = (userId: string, id: string) => {
    const entry = jobs.get(id);
    return entry?.userId === userId ? entry : undefined;
  };

  return {
    start(userId: string, total: number, task: (signal: AbortSignal, progress: (done: number) => void) => Promise<number>, ended: (job: MongoJob) => Promise<void>): MongoJob {
      const entry: Entry = { userId, job: { id: randomUUID(), state: 'running', done: 0, total }, controller: new AbortController() };
      const { job, controller } = entry;
      jobs.set(job.id, entry);
      void (async () => {
        try {
          job.done = await task(controller.signal, (done) => (job.done = done));
          job.state = controller.signal.aborted ? 'cancelled' : 'done';
        } catch (err) {
          job.state = 'failed';
          job.error = (err as Error).message;
        }
        await ended(job).catch(() => {});
        setTimeout(() => jobs.delete(job.id), KEEP_MS).unref();
      })();
      return { ...job };
    },
    get: (userId: string, id: string) => owned(userId, id)?.job,
    cancel: (userId: string, id: string) => owned(userId, id)?.controller.abort(),
    /** À l'arrêt du serveur. */
    stop: () => jobs.forEach((e) => e.controller.abort()),
  };
}
