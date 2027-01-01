import type { Filter, FilterOp, ObjectDescription, Sort, Values } from '@ologicdb/shared';
import { DataError, type DataAccess, type ImportRow, type ObjectRef, type RawValue } from './types';

export type Param = string | number | boolean | null;
export interface Result {
  rows: Record<string, unknown>[];
  /** Nombre de lignes touchées par une écriture. */
  affected: number;
}
export type Exec = (sql: string, params?: Param[]) => Promise<Result>;
type Column = ObjectDescription['columns'][number];

export interface Dialect {
  quote(identifier: string): string;
  /** Marqueur du n-ième paramètre, à partir de 1. */
  param(n: number): string;
  table(ref: ObjectRef): string;
  like(column: string, param: string): string;
  /** Caractères à neutraliser dans un motif LIKE. */
  likeSpecials: RegExp;
  /** Expression de lecture d'une colonne, sans alias. */
  select?(expression: string, type: string): string;
  decode?(value: unknown, column: Column): RawValue;
  /** Littéral texte, pour présenter à l'utilisateur la requête construite. */
  literal?(value: string): string;
  /** Valeurs que l'application ne sait pas réécrire fidèlement. */
  readOnly?(column: Column): boolean;
  paginate(order: string, limit: number, offset: number): string;
  /** `columns` : les colonnes de la table, citées (Oracle n'a pas `default values`). */
  insertDefaults(table: string, columns: string[]): string;
  /** Écriture de plusieurs lignes, pour les moteurs sans `values (…), (…)`. */
  insertMany?(table: string, columns: string[], tuples: string[]): string;
}

export interface Sql {
  dialect: Dialect;
  session<T>(database: string, write: boolean, fn: (exec: Exec) => Promise<T>): Promise<T>;
  /** Comme une session en lecture, dont la requête en cours est tuée quand `signal` s'interrompt. */
  interruptible?<T>(database: string, signal: AbortSignal, fn: (exec: Exec) => Promise<T>): Promise<T>;
  /** Plusieurs écritures validées ensemble ou pas du tout. */
  transaction<T>(database: string, fn: (exec: Exec) => Promise<T>): Promise<T>;
  /** Enveloppe un INSERT d'import (MSSQL : colonnes d'identité). */
  importWrapper?(exec: Exec, ref: ObjectRef, columns: string[]): Promise<(insert: string) => string>;
  describe(exec: Exec, ref: ObjectRef): Promise<ObjectDescription>;
  /** Les lignes d'une lecture, par paquets non vides, au rythme de qui les consomme. */
  cursor?(database: string, statement: string, params: Param[]): AsyncGenerator<Record<string, unknown>[], void, undefined>;
}

const BINARY = /blob|binary|bytea|bit varying|geometry|geography|rowversion|timestamp$/i;

/** Colonnes identifiant une ligne : clé primaire, sinon contrainte d'unicité sans colonne nulle. */
export function rowKey({ columns, keys }: ObjectDescription): string[] {
  const primary = keys.find((k) => k.kind === 'primary');
  if (primary) return primary.columns;
  const required = new Set(columns.filter((c) => !c.nullable).map((c) => c.name));
  return keys.find((k) => k.kind === 'unique' && k.columns.length && k.columns.every((c) => required.has(c)))?.columns ?? [];
}

export function clause(d: Dialect, expression: string, op: FilterOp, value = '', bind: (value: string) => string): string {
  if (op === 'isNull') return `${expression} is null`;
  if (op === 'notNull') return `${expression} is not null`;
  if (op === 'contains' || op === 'startsWith') {
    const escaped = value.replace(d.likeSpecials, '\\$&');
    return d.like(expression, bind(op === 'contains' ? `%${escaped}%` : `${escaped}%`));
  }
  return `${expression} ${{ eq: '=', neq: '<>', lt: '<', lte: '<=', gt: '>', gte: '>=' }[op]} ${bind(value)}`;
}

export function sqlData({ dialect: d, session, transaction, describe, cursor }: Sql): DataAccess {
  /** Seuls les noms de colonnes connus du catalogue entrent dans le SQL. */
  function known(description: ObjectDescription, name: string): Column {
    const column = description.columns.find((c) => c.name === name);
    if (!column) throw new DataError('invalid_column', name);
    return column;
  }

  function where(description: ObjectDescription, filters: Filter[], params: Param[]): string {
    const bind = (value: Param) => d.param(params.push(value));
    const clauses = filters.map(({ column, op, value }) => clause(d, d.quote(known(description, column).name), op, value, bind));
    return clauses.length ? ` where ${clauses.join(' and ')}` : '';
  }

  /** Exige exactement les colonnes de la clé, pour qu'une écriture ne puisse viser qu'une ligne. */
  function whereKey(description: ObjectDescription, key: Values, params: Param[]): string {
    const columns = rowKey(description);
    const valid = columns.length && Object.keys(key).length === columns.length && columns.every((c) => key[c] !== undefined && key[c] !== null);
    if (!valid) throw new DataError('not_editable');
    return ` where ${columns.map((c) => `${d.quote(c)} = ${d.param(params.push(key[c]!))}`).join(' and ')}`;
  }

  function writable(description: ObjectDescription, values: Values): [string, Param][] {
    return Object.entries(values).map(([name, value]) => {
      if (d.readOnly?.(known(description, name)) ?? BINARY.test(known(description, name).type)) throw new DataError('not_editable', name);
      return [d.quote(name), value];
    });
  }

  /** À appeler dans une transaction : lever annule l'écriture. */
  async function exactlyOne(exec: Exec, sql: string, params: Param[]) {
    const { affected } = await exec(sql, params);
    // Plusieurs lignes : la clé n'est pas unique (héritage de tables PostgreSQL, par exemple).
    if (affected !== 1) throw new DataError(affected ? 'not_editable' : 'row_not_found');
  }

  /** La lecture d'une table, filtrée et triée. */
  function selection(description: ObjectDescription, filters: Filter[], sort: Sort[]) {
    const key = rowKey(description);
    const params: Param[] = [];
    const clause = where(description, filters, params);
    const sorted = sort.map((s) => `${d.quote(known(description, s.column).name)} ${s.dir}`);
    // La clé départage les ex æquo : sans cela la pagination peut répéter ou sauter des lignes.
    const tail = key.filter((c) => !sort.some((s) => s.column === c)).map((c) => d.quote(c));
    // Alias neutres : un tri sur une colonne convertie doit porter sur la valeur d'origine, pas sur son texte.
    const select = description.columns.map((c, i) => `${d.select?.(d.quote(c.name), c.type) ?? d.quote(c.name)} as ${d.quote(`_o${i}`)}`);
    return { key, params, clause, select: select.join(', '), order: [...sorted, ...tail].join(', ') };
  }

  const decode = (columns: ObjectDescription['columns'], rows: Record<string, unknown>[]) =>
    rows.map((row) =>
      columns.map((c, i) => {
        const value = row[`_o${i}`];
        if (value === null || value === undefined) return null;
        return d.decode ? d.decode(value, c) : (value as RawValue);
      }),
    );

  const stream: DataAccess['export'] = cursor && (async (ref, { filters, sort, limit }) => {
    const plan = await session(ref.database, false, async (exec) => {
      const description = await describe(exec, ref);
      const { params, clause, select, order } = selection(description, filters, sort);
      const from = `from ${d.table(ref)}${clause}`;
      const beyond = await exec(`select 1 as ${d.quote('x')} ${from}${d.paginate('', 1, limit)}`, params);
      return {
        columns: description.columns,
        statement: `select ${select} ${from}${d.paginate(order, limit, 0)}`,
        params,
        truncated: beyond.rows.length > 0,
      };
    });
    const batches = cursor(ref.database, plan.statement, plan.params);
    // Le premier paquet est lu d'avance : un refus du serveur répond encore par une erreur.
    const first = await batches.next();
    return {
      columns: plan.columns.map((c) => c.name),
      truncated: plan.truncated,
      rows: (async function* () {
        try {
          for (let next = first; !next.done; next = await batches.next()) yield decode(plan.columns, next.value);
        } finally {
          await batches.return(undefined);
        }
      })(),
    };
  });

  return {
    ...(stream ? { export: stream } : {}),
    browse: (ref, { filters, sort, limit, offset }) =>
      session(ref.database, false, async (exec) => {
        const description = await describe(exec, ref);
        const { columns } = description;
        const { key, params, select, clause, order } = selection(description, filters, sort);
        const { rows } = await exec(`select ${select} from ${d.table(ref)}${clause}${d.paginate(order, limit + 1, offset)}`, params);
        const decoded = decode(columns, rows.slice(0, limit));
        return {
          columns: columns.map((c) => ({ name: c.name, type: c.type, readOnly: d.readOnly?.(c) ?? BINARY.test(c.type) })),
          rows: decoded,
          rowKeys: decoded.map((row) => {
            if (!key.length) return null;
            const values = key.map((name) => [name, row[columns.findIndex((c) => c.name === name)]!] as const);
            if (values.some(([, v]) => v === null || Buffer.isBuffer(v))) return null;
            return Object.fromEntries(values) as Values;
          }),
          hasMore: rows.length > limit,
        };
      }),

    count: (ref, filters) =>
      session(ref.database, false, async (exec) => {
        const description = await describe(exec, ref);
        const params: Param[] = [];
        const clause = where(description, filters, params);
        const { rows } = await exec(`select count(*) as ${d.quote('n')} from ${d.table(ref)}${clause}`, params);
        return Number(rows[0]!.n);
      }),

    insert: (ref, { values = {} }) =>
      session(ref.database, true, async (exec) => {
        const description = await describe(exec, ref);
        const entries = writable(description, values);
        const sql = entries.length
          ? `insert into ${d.table(ref)} (${entries.map((e) => e[0]).join(', ')}) values (${entries.map((_, i) => d.param(i + 1)).join(', ')})`
          : d.insertDefaults(d.table(ref), description.columns.map((c) => d.quote(c.name)));
        await exec(sql, entries.map((e) => e[1]));
      }),

    update: (ref, { key, values = {} }) =>
      transaction(ref.database, async (exec) => {
        const description = await describe(exec, ref);
        const entries = writable(description, values);
        const params: Param[] = entries.map((e) => e[1]);
        const set = entries.map(([id], i) => `${id} = ${d.param(i + 1)}`).join(', ');
        const clause = whereKey(description, key, params);
        if (entries.length) await exactlyOne(exec, `update ${d.table(ref)} set ${set}${clause}`, params);
      }),

    remove: (ref, key) =>
      transaction(ref.database, async (exec) => {
        const params: Param[] = [];
        const clause = whereKey(await describe(exec, ref), key, params);
        await exactlyOne(exec, `delete from ${d.table(ref)}${clause}`, params);
      }),
  };
}

/** Regroupe les lignes consécutives ayant les mêmes colonnes, pour des INSERT multiples. */
export function batches(rows: Values[], maxParams = 2000, maxRows = 500): { columns: string[]; rows: Values[] }[] {
  const result: { columns: string[]; signature: string; rows: Values[] }[] = [];
  for (const row of rows) {
    const columns = Object.keys(row);
    const signature = JSON.stringify(columns);
    const last = result.at(-1);
    const size = Math.max(1, Math.min(maxRows, Math.floor(maxParams / (columns.length || 1))));
    if (last && columns.length && last.signature === signature && last.rows.length < size) last.rows.push(row);
    else result.push({ columns, signature, rows: [row] });
  }
  return result;
}

export function sqlImport({ dialect: d, describe, transaction, importWrapper }: Sql) {
  return (ref: ObjectRef, rows: ImportRow[]): Promise<number> =>
    transaction(ref.database, async (exec) => {
      const description = await describe(exec, ref);
      const values = rows as Values[];
      const names = [...new Set(values.flatMap((r) => Object.keys(r)))];
      for (const name of names) {
        const column = description.columns.find((c) => c.name === name);
        if (!column) throw new DataError('invalid_column', name);
        if (d.readOnly?.(column) ?? BINARY.test(column.type)) throw new DataError('not_editable', name);
      }
      const wrap = (await importWrapper?.(exec, ref, names)) ?? ((sql: string) => sql);
      let done = 0;
      for (const batch of batches(values)) {
        const params: Param[] = [];
        const tuple = (row: Values) => `(${batch.columns.map((c) => d.param(params.push(row[c]!))).join(', ')})`;
        const insert = () => {
          const columns = batch.columns.map(d.quote);
          const tuples = batch.rows.map(tuple);
          return d.insertMany?.(d.table(ref), columns, tuples) ?? `insert into ${d.table(ref)} (${columns.join(', ')}) values ${tuples.join(', ')}`;
        };
        const sql = batch.columns.length ? wrap(insert()) : d.insertDefaults(d.table(ref), description.columns.map((c) => d.quote(c.name)));
        await exec(sql, params).catch((err: Error) => {
          throw new DataError('invalid_import', `${done + 1}–${done + batch.rows.length} : ${err.message}`);
        });
        done += batch.rows.length;
      }
      return done;
    });
}

/** Transaction sur les moteurs dont la session garde une seule connexion. */
export const inTransaction =
  (session: Sql['session']): Sql['transaction'] =>
  (database, fn) =>
    session(database, true, async (exec) => {
      await exec('begin');
      try {
        const result = await fn(exec);
        await exec('commit');
        return result;
      } catch (err) {
        await exec('rollback').catch(() => {});
        throw err;
      }
    });
