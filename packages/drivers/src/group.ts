/** Regroupe des lignes par nom en conservant l'ordre d'arrivée. */
export function groupBy<T, R>(rows: T[], key: (row: T) => string, init: (row: T) => R, add: (acc: R, row: T) => void): R[] {
  const map = new Map<string, R>();
  for (const row of rows) {
    let acc = map.get(key(row));
    if (!acc) map.set(key(row), (acc = init(row)));
    add(acc, row);
  }
  return [...map.values()];
}

/** Range des lignes sous leur clé, en conservant l'ordre d'arrivée. */
export function bucket<T, K>(rows: T[], key: (row: T) => K): Map<K, T[]> {
  const map = new Map<K, T[]>();
  for (const row of rows) {
    const found = map.get(key(row));
    if (found) found.push(row);
    else map.set(key(row), [row]);
  }
  return map;
}
