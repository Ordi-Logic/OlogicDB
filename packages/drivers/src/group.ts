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
