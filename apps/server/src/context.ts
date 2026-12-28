import type { Vault } from './crypto';
import type { Env } from './env';
import { HttpError } from './errors';
import type { ConfigRepository } from './store';

export interface AppContext {
  env: Env;
  vault: Vault;
  /** null tant que l'assistant d'installation n'a pas été exécuté. */
  store: ConfigRepository | null;
  setupToken: string | null;
  repo(): ConfigRepository;
}

export function createContext(env: Env, vault: Vault, store: ConfigRepository | null, setupToken: string | null): AppContext {
  return {
    env, vault, store, setupToken,
    repo() {
      if (!this.store) throw new HttpError(409, 'not_installed');
      return this.store;
    },
  };
}
