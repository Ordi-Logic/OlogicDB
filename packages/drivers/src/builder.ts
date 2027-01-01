import type { BuilderSpec, ColumnRef, ObjectDescription } from '@ologicdb/shared';
import { clause, type Exec, type Param, type Sql } from './sql';
import { DataError, type QueryAccess, type RawSet, type RawValue } from './types';

type Column = ObjectDescription['columns'][number];

/** Type du résultat d'un agrégat, pour sa relecture. */
function resultType(column: Column | null, aggregate?: string): string {
  if (aggregate === 'count') return 'bigint';
  if (aggregate === 'sum' || aggregate === 'avg') return /float|real|double/i.test(column!.type) ? column!.type : 'numeric';
  return column!.type;
}

export function sqlBuild({ dialect: d, session, interruptible, describe }: Sql, database: string, spec: BuilderSpec, signal?: AbortSignal) {
  const build = async (exec: Exec) => {
    const tables = [spec.from, ...spec.joins.map((j) => j.table)];
    const described: ObjectDescription[] = [];
    for (const t of tables) described.push(await describe(exec, { database, schema: t.schema, name: t.name }));

    /** Seuls des noms présents au catalogue entrent dans le SQL. */
    function resolve({ table, column }: ColumnRef) {
      const found = described[table]?.columns.find((c) => c.name === column);
      if (!found) throw new DataError('invalid_column', column);
      return { expression: `t${table}.${d.quote(found.name)}`, column: found };
    }

    const outputs = spec.columns.length
      ? spec.columns
      : described.flatMap((x, table) => x.columns.map((c) => ({ table, column: c.name, aggregate: undefined })));
    const items = outputs.map((o) => {
      if (o.aggregate === 'count' && o.column === '*') return { expression: 'count(*)', type: 'bigint', name: 'count(*)', plain: null };
      const { expression, column } = resolve(o);
      const label = tables.length > 1 ? `${tables[o.table]!.name}.${column.name}` : column.name;
      return o.aggregate
        ? { expression: `${o.aggregate}(${expression})`, type: resultType(column, o.aggregate), name: `${o.aggregate}(${label})`, plain: null }
        : { expression, type: column.type, name: label, plain: expression };
    });
    const grouped = items.some((i) => !i.plain);

    const joins = spec.joins.map((j, i) => {
      const index = i + 1;
      if (j.left.table >= index) throw new DataError('invalid_query');
      const ref = d.table({ database, schema: j.table.schema, name: j.table.name });
      return ` ${j.type === 'left' ? 'left join' : 'inner join'} ${ref} t${index} on ${resolve(j.left).expression} = ${resolve({ table: index, column: j.right }).expression}`;
    });

    function statement(bind: (value: string) => string, select: string[]) {
      const conditions = spec.filters.map((f) => clause(d, resolve(f).expression, f.op, f.value, bind));
      const order = spec.sort.map((s) => {
        const item = items[s.output];
        if (!item) throw new DataError('invalid_query');
        return `${item.expression} ${s.dir}`;
      });
      const group = grouped ? items.filter((i) => i.plain).map((i) => i.plain!) : [];
      return (
        `select ${select.join(', ')}\nfrom ${d.table({ database, schema: spec.from.schema, name: spec.from.name })} t0${joins.join('')}` +
        (conditions.length ? `\nwhere ${conditions.join(' and ')}` : '') +
        (group.length ? `\ngroup by ${group.join(', ')}` : '') +
        d.paginate(order.join(', '), spec.limit, 0).replace(/^ /, '\n')
      );
    }

    const params: Param[] = [];
    const sql = statement(
      (value) => d.param(params.push(value)),
      items.map((i, n) => `${d.select?.(i.expression, i.type) ?? i.expression} as ${d.quote(`_o${n}`)}`),
    );
    // Entre deux requêtes, rien n'est à tuer : la suivante ne doit pas partir.
    if (signal?.aborted) throw new DataError('cancelled');
    const { rows } = await exec(sql, params);
    const set: RawSet = {
      columns: items.map((i) => i.name),
      rows: rows.map((row) =>
        items.map((item, n) => {
          const value = row[`_o${n}`];
          if (value === null || value === undefined) return null;
          return d.decode ? d.decode(value, { type: item.type } as Column) : (value as RawValue);
        }),
      ),
      truncated: false,
    };
    const literal = d.literal ?? ((v: string) => `'${v.replaceAll("'", "''")}'`);
    const text = statement(literal, items.map((i) => `${i.expression} as ${d.quote(i.name)}`));
    return { text, set };
  };
  return signal && interruptible ? interruptible(database, signal, build) : session(database, false, build);
}

export const sqlBuilder = (sql: Sql): Pick<QueryAccess, 'build'> => ({
  build: (database, spec, { signal }) => sqlBuild(sql, database, spec, signal),
});
