import { useMutation, useQueries, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AGGREGATES, FILTER_OPS, type Aggregate, type BuilderSpec, type ColumnRef, type FilterOp, type ResultSet, type TableColumns } from '@ologicdb/shared/model';
import { api } from '../api';
import { ResultGrid } from './ResultGrid';
import { Split } from './Split';
import { describeQuery, type DatabaseTarget } from './Tree';
import { ErrorMessage } from './ui';

/** Dans les listes déroulantes, une colonne est désignée par "<n° de table>:<nom>". */
const toRef = (value: string): ColumnRef => ({ table: Number(value.slice(0, value.indexOf(':'))), column: value.slice(value.indexOf(':') + 1) });

interface Join { type: 'inner' | 'left'; table: string; left: string; right: string }
interface Column { ref: string; aggregate: Aggregate | '' }
interface Filter { ref: string; op: FilterOp; value: string }
interface SortRow { output: number; dir: 'asc' | 'desc' }
interface State { from: string; joins: Join[]; columns: Column[]; filters: Filter[]; sort: SortRow[]; limit: number }

const empty: State = { from: '', joins: [], columns: [], filters: [], sort: [], limit: 100 };

export function BuilderTab({ target, canQuery, onOpenQuery }: { target: DatabaseTarget; canQuery: boolean; onOpenQuery: (text: string) => void }) {
  const { t } = useTranslation();
  const [state, setState] = useState<State>(empty);
  const url = `/connections/${target.connectionId}`;
  const tables = useQuery({
    queryKey: ['tree', target.connectionId, 'schema', target.database],
    queryFn: () => api<TableColumns[]>(`${url}/schema?db=${encodeURIComponent(target.database)}`),
  });
  const label = (x: { schema?: string; name: string }) => (x.schema ? `${x.schema}.${x.name}` : x.name);
  const find = (name: string) => tables.data?.find((x) => label(x) === name);

  // Les colonnes viennent de la description de chaque table choisie (MongoDB : d'un échantillon).
  const chosen = [state.from, ...state.joins.map((j) => j.table)];
  const described = useQueries({
    queries: chosen.map((name) => {
      const table = find(name);
      return {
        ...describeQuery({ connectionId: target.connectionId, connectionName: '', engine: target.engine, database: target.database, schema: table?.schema, name: table?.name ?? '', kind: 'table' as const }),
        enabled: !!table,
      };
    }),
  });
  const columnsOf = (i: number) => described[i]?.data?.columns.map((c) => c.name) ?? [];
  const options = (upTo = chosen.length) =>
    chosen.slice(0, upTo).flatMap((name, i) => (name ? columnsOf(i).map((c) => ({ value: `${i}:${c}`, text: chosen.length > 1 ? `${name}.${c}` : c })) : []));
  const all = options();

  const build = useMutation({
    mutationFn: (spec: BuilderSpec) => api<{ text: string; sets: ResultSet[] }>(`${url}/build`, 'POST', { db: target.database, spec }),
  });
  const update = (patch: Partial<State>) => {
    setState({ ...state, ...patch });
    build.reset();
  };
  function at<K extends 'joins' | 'columns' | 'filters' | 'sort'>(key: K, i: number, patch: Partial<State[K][number]>) {
    update({ [key]: state[key].map((row, j) => (j === i ? { ...row, ...patch } : row)) });
  }
  const without = <T,>(list: T[], i: number) => list.filter((_, j) => j !== i);

  function run() {
    const from = find(state.from)!;
    build.mutate({
      from: { schema: from.schema, name: from.name },
      joins: state.joins.map((j) => {
        const table = find(j.table)!;
        return { type: j.type, table: { schema: table.schema, name: table.name }, left: toRef(j.left), right: j.right };
      }),
      columns: state.columns.map((c) => ({ ...toRef(c.ref), ...(c.aggregate ? { aggregate: c.aggregate } : {}) })),
      filters: state.filters.map((f) => ({ ...toRef(f.ref), op: f.op, value: f.value })),
      sort: state.sort,
      limit: state.limit,
    });
  }

  const tableSelect = (value: string, aria: string, onChange: (v: string) => void) => (
    <select aria-label={aria} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">—</option>
      {tables.data?.map((x) => <option key={label(x)} value={label(x)}>{label(x)}</option>)}
    </select>
  );
  const columnSelect = (value: string, aria: string, list: { value: string; text: string }[], onChange: (v: string) => void) => (
    <select aria-label={aria} value={value} onChange={(e) => onChange(e.target.value)}>
      {list.map((o) => <option key={o.value} value={o.value}>{o.text}</option>)}
    </select>
  );
  const removeButton = (onClick: () => void) => <button type="button" aria-label={t('common.delete')} onClick={onClick}>×</button>;
  const ready = !!state.from && all.length > 0 && state.joins.every((j) => j.table && j.left && j.right);

  return (
    <Split name="builder" className="builder flush" top={
    <>
      <ErrorMessage error={tables.error ?? described.find((d) => d.error)?.error} />
      <fieldset>
        <legend>{t('builder.tables')}</legend>
        <div className="actions">
          {t('builder.from')} {tableSelect(state.from, t('builder.from'), (from) => update({ ...empty, from, limit: state.limit }))}
        </div>
        {state.joins.map((join, i) => (
          <div className="actions" key={i}>
            <select aria-label={t('builder.joinType')} value={join.type} onChange={(e) => at('joins', i, { type: e.target.value as Join['type'] })}>
              <option value="inner">{t('builder.inner')}</option>
              <option value="left">{t('builder.left')}</option>
            </select>
            {/* Changer de table invalide les choix qui en dépendent. */}
            {tableSelect(join.table, t('builder.joinTable'), (table) =>
              update({
                joins: [...state.joins.slice(0, i), { ...join, table, right: '' }],
                columns: [], filters: [], sort: [],
              }),
            )}
            {t('builder.on')}
            <select aria-label={t('builder.leftColumn')} value={join.left} onChange={(e) => at('joins', i, { left: e.target.value })}>
              <option value="">—</option>
              {options(i + 1).map((o) => <option key={o.value} value={o.value}>{o.text}</option>)}
            </select>
            =
            <select aria-label={t('builder.rightColumn')} value={join.right} onChange={(e) => at('joins', i, { right: e.target.value })}>
              <option value="">—</option>
              {columnsOf(i + 1).map((c) => <option key={c}>{c}</option>)}
            </select>
            {removeButton(() => update({ joins: state.joins.slice(0, i), columns: [], filters: [], sort: [] }))}
          </div>
        ))}
        <div className="actions">
          <button type="button" disabled={!state.from} onClick={() => update({ joins: [...state.joins, { type: 'inner', table: '', left: '', right: '' }] })}>{t('builder.addJoin')}</button>
        </div>
      </fieldset>

      <fieldset>
        <legend>{t('builder.columns')}</legend>
        {!state.columns.length && <small>{t('builder.allColumns')}</small>}
        {state.columns.map((column, i) => (
          <div className="actions" key={i}>
            <select aria-label={t('builder.aggregate')} value={column.aggregate} onChange={(e) => {
              const aggregate = e.target.value as Aggregate | '';
              at('columns', i, { aggregate, ref: column.ref === '0:*' && aggregate !== 'count' ? all[0]!.value : column.ref });
            }}>
              <option value="">{t('builder.noAggregate')}</option>
              {AGGREGATES.map((a) => <option key={a} value={a}>{a}</option>)}
            </select>
            {columnSelect(column.ref, t('data.column'), column.aggregate === 'count' ? [{ value: '0:*', text: '*' }, ...all] : all, (ref) => at('columns', i, { ref }))}
            {removeButton(() => update({ columns: without(state.columns, i), sort: [] }))}
          </div>
        ))}
        <div className="actions">
          <button type="button" disabled={!all.length} onClick={() => update({ columns: [...state.columns, { ref: all[0]!.value, aggregate: '' }] })}>{t('builder.addColumn')}</button>
        </div>
      </fieldset>

      <fieldset>
        <legend>{t('builder.filters')}</legend>
        {state.filters.map((filter, i) => (
          <div className="actions" key={i}>
            {columnSelect(filter.ref, t('builder.filterColumn'), all, (ref) => at('filters', i, { ref }))}
            <select aria-label={t('data.operator')} value={filter.op} onChange={(e) => at('filters', i, { op: e.target.value as FilterOp })}>
              {FILTER_OPS.map((op) => <option key={op} value={op}>{t(`ops.${op}`)}</option>)}
            </select>
            {filter.op !== 'isNull' && filter.op !== 'notNull' && <input aria-label={t('data.value')} value={filter.value} onChange={(e) => at('filters', i, { value: e.target.value })} />}
            {removeButton(() => update({ filters: without(state.filters, i) }))}
          </div>
        ))}
        <div className="actions">
          <button type="button" disabled={!all.length} onClick={() => update({ filters: [...state.filters, { ref: all[0]!.value, op: 'eq', value: '' }] })}>{t('data.addFilter')}</button>
        </div>
      </fieldset>

      <fieldset>
        <legend>{t('builder.sort')}</legend>
        {!state.columns.length && <small>{t('builder.sortNeedsColumns')}</small>}
        {state.sort.map((sort, i) => (
          <div className="actions" key={i}>
            <select aria-label={t('builder.sortColumn')} value={sort.output} onChange={(e) => at('sort', i, { output: Number(e.target.value) })}>
              {state.columns.map((c, n) => {
                const text = c.ref === '0:*' ? '*' : all.find((o) => o.value === c.ref)?.text;
                return <option key={n} value={n}>{c.aggregate ? `${c.aggregate}(${text})` : text}</option>;
              })}
            </select>
            <select aria-label={t('builder.direction')} value={sort.dir} onChange={(e) => at('sort', i, { dir: e.target.value as SortRow['dir'] })}>
              <option value="asc">{t('builder.asc')}</option>
              <option value="desc">{t('builder.desc')}</option>
            </select>
            {removeButton(() => update({ sort: without(state.sort, i) }))}
          </div>
        ))}
        <div className="actions">
          <button type="button" disabled={!state.columns.length || state.sort.length >= 5} onClick={() => update({ sort: [...state.sort, { output: 0, dir: 'asc' }] })}>{t('builder.addSort')}</button>
        </div>
      </fieldset>

      <div className="actions">
        <button className="primary" disabled={!ready || build.isPending} onClick={run}>{t('query.run')}</button>
        <label className="check">
          {t('query.limit')}
          <input type="number" min={1} max={10000} value={state.limit} onChange={(e) => update({ limit: Math.min(10000, Math.max(1, Number(e.target.value) || 1)) })} />
        </label>
      </div>
    </>
    }>
      <ErrorMessage error={build.error} />
      {!build.data && !build.error && <p className="muted">{t(build.isPending ? 'query.running' : 'split.pending')}</p>}
      {build.data && (
        <>
          <pre>{build.data.text}</pre>
          {canQuery && (
            <div className="actions">
              <button onClick={() => onOpenQuery(build.data.text)}>{t('builder.openInEditor')}</button>
            </div>
          )}
          {build.data.sets.map((set, i) => <ResultGrid key={i} set={set} />)}
        </>
      )}
    </Split>
  );
}
