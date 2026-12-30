import type { KeyObject } from 'node:crypto';
import type { Vault } from './crypto';
import type { Env } from './env';
import { HttpError } from './errors';
import type { Checkin } from './licensing/checkin';
import { officialPublicKey } from './licensing/format';
import type { ConfigRepository } from './store';

export interface AppContext {
  env: Env;
  vault: Vault;
  /** null tant que l'assistant d'installation n'a pas été exécuté. */
  store: ConfigRepository | null;
  setupToken: string | null;
  repo(): ConfigRepository;
  /** Clé qui vérifie les licences ; remplacée dans les tests. */
  licenseKey: KeyObject | null;
  /** Absent quand les envois sont coupés. */
  checkin?: Checkin;
}

export function createContext(env: Env, vault: Vault, store: ConfigRepository | null, setupToken: string | null, licenseKey = officialPublicKey()): AppContext {
  return {
    env, vault, store, setupToken, licenseKey,
    repo() {
      if (!this.store) throw new HttpError(409, 'not_installed');
      return this.store;
    },
  };
}
