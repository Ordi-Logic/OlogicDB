import { useState } from 'react';

/** État conservé d'une session à l'autre dans ce navigateur. */
export function useStored<T>(key: string, initial: T): [T, (next: T | ((current: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const stored = localStorage.getItem(key);
      return stored === null ? initial : (JSON.parse(stored) as T);
    } catch {
      return initial;
    }
  });
  const set = (next: T | ((current: T) => T)) =>
    setValue((current) => {
      const result = typeof next === 'function' ? (next as (c: T) => T)(current) : next;
      localStorage.setItem(key, JSON.stringify(result));
      return result;
    });
  return [value, set];
}
