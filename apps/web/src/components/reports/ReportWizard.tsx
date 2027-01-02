import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  CHART_TYPES, CURRENCIES, DATE_BUCKETS, FILTER_OPS, PAPER_SIZES, REPORT_AGGREGATES, REPORT_FORMATS, REPORT_MAX_GROUPS, REPORT_MAX_SOURCES,
  type ConnectionSummary, type FilterOp, type ObjectDescription, type ReportColumn, type ReportResult, type ReportSource, type ReportSpec,
  type SavedReport, type TableColumns,
} from '@ologicdb/shared/model';
import { api, saveFile } from '../../api';
import { useFeature } from '../../license';
import { Modal } from '../Modal';
import { ProNotice } from '../ProNotice';
import { describeQuery } from '../Tree';
import { ErrorMessage, Field, Tabs } from '../ui';
import { formatter, reportCsv } from './format';
import { ReportView } from './ReportView';
import {
  emptyPair, emptySource, isFederated, missing, moveColumn, refValue, removeColumn, removeSource, replaceSource, suggestLink, tidy, toRef,
} from './spec';

const STEPS = ['data', 'links', 'columns', 'groups', 'layout', 'preview'] as const;
type Step = (typeof STEPS)[number];
interface Choice { value: string; text: string; name: string; type: string }

const tableKey = (x: { schema?: string; name: string }) => JSON.stringify([x.schema ?? null, x.name]);
const tableLabel = (x: { schema?: string; name: string }) => (x.schema ? `${x.schema}.${x.name}` : x.name);

function SourceRow({ index, source, connections, onChange, onRemove }: {
  index: number; source: ReportSource; connections: ConnectionSummary[]; onChange: (source: ReportSource) => void; onRemove?: () => void;
}) {
  const { t } = useTranslation();
  const url = `/connections/${source.connectionId}`;
  const databases = useQuery({
    queryKey: ['tree', source.connectionId, 'databases'],
    queryFn: () => api<string[]>(`${url}/databases`),
    enabled: !!source.connectionId,
  });
  const tables = useQuery({
    queryKey: ['tree', source.connectionId, 'schema', source.db],
    queryFn: () => api<TableColumns[]>(`${url}/schema?db=${encodeURIComponent(source.db)}`),
    enabled: !!source.db,
  });
  // Une seule base (SQLite) : inutile de la faire choisir.
  const only = databases.data?.length === 1 ? databases.data[0]! : '';
  useEffect(() => {
    if (only && !source.db) onChange({ ...source, db: only });
  });

  return (
    <fieldset>
      <legend>{t('reports.sourceNumber', { number: index + 1 })}</legend>
      <div className="actions">
        <Field label={t('reports.connection')}>
          <select value={source.connectionId} onChange={(e) => onChange({ ...emptySource(), connectionId: e.target.value })}>
            <option value="">—</option>
            {connections.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
        <Field label={t('reports.database')}>
          <select value={source.db} disabled={!source.connectionId} onChange={(e) => onChange({ connectionId: source.connectionId, db: e.target.value, name: '' })}>
            <option value="">—</option>
            {databases.data?.map((d) => <option key={d}>{d}</option>)}
          </select>
        </Field>
        <Field label={t('reports.table')}>
          <select
            value={source.name ? tableKey(source) : ''}
            disabled={!source.db}
            onChange={(e) => {
              const found = tables.data?.find((x) => tableKey(x) === e.target.value);
              onChange({ connectionId: source.connectionId, db: source.db, name: found?.name ?? '', ...(found?.schema ? { schema: found.schema } : {}) });
            }}
          >
            <option value="">—</option>
            {tables.data?.map((x) => <option key={tableKey(x)} value={tableKey(x)}>{tableLabel(x)}</option>)}
          </select>
        </Field>
        {onRemove && <button type="button" aria-label={`${t('common.delete')} ${t('reports.sourceNumber', { number: index + 1 })}`} onClick={onRemove}>×</button>}
      </div>
      <ErrorMessage error={databases.error ?? tables.error} />
    </fieldset>
  );
}

export function ReportWizard({ initial, connections, onClose }: { initial: SavedReport | ReportSpec; connections: ConnectionSummary[]; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const federation = useFeature('reports-federation');
  const existing = 'spec' in initial ? initial : null;
  const [spec, setSpec] = useState<ReportSpec>(existing?.spec ?? (initial as ReportSpec));
  const [saved, setSaved] = useState(existing ? { id: existing.id, name: existing.name } : null);
  const [naming, setNaming] = useState<string | null>(null);
  const [step, setStep] = useState<Step>(existing ? 'preview' : 'data');
  const update = (patch: Partial<ReportSpec>) => {
    setSpec((current) => tidy({ ...current, ...patch }));
    save.reset();
  };

  // Colonnes et clés de chaque source choisie (MongoDB : d'un échantillon).
  const described = useQueries({
    queries: spec.sources.map((s) => ({
      ...describeQuery({ connectionId: s.connectionId, connectionName: '', engine: 'sqlite', database: s.db, schema: s.schema, name: s.name, kind: 'table' }),
      enabled: !!s.name,
    })),
  });
  const descriptions: (ObjectDescription | undefined)[] = described.map((d) => d.data);
  const columnsOf = (source: number) => descriptions[source]?.columns ?? [];
  const sourceName = (i: number) => {
    const source = spec.sources[i]!;
    const twice = spec.sources.filter((s) => s.name === source.name).length > 1;
    return twice ? `${source.name} (${i + 1})` : source.name;
  };
  const fields: Choice[] = spec.sources.flatMap((s, source) =>
    columnsOf(source).map((c) => ({
      value: refValue({ source, column: c.name }),
      text: spec.sources.length > 1 ? `${sourceName(source)}.${c.name}` : c.name,
      name: c.name,
      type: c.type,
    })),
  );
  const field = (value: string) => fields.find((f) => f.value === value);
  const columnFor = (value: string): ReportColumn => {
    const found = field(value)!;
    return { ...toRef(value), label: found.name, format: /^(date|timestamp|datetime)/i.test(found.type) ? 'date' : 'auto' };
  };

  // Proposer un lien une fois pour chaque nouvelle table, sans écraser un choix.
  const proposed = useRef(new Set<string>());
  useEffect(() => {
    spec.joins.forEach((join, i) => {
      const index = i + 1;
      if (!descriptions[index] || descriptions.slice(0, index).some((d) => !d)) return;
      const key = JSON.stringify(spec.sources.slice(0, index + 1));
      if (proposed.current.has(key)) return;
      proposed.current.add(key);
      if (join.on.some((p) => p.left.column || p.right)) return;
      const on = suggestLink(spec.sources, descriptions, index);
      if (on) setSpec((current) => ({ ...current, joins: current.joins.map((j, n) => (n === i ? { ...j, on } : j)) }));
    });
  });

  const gaps = missing(spec);
  const blocked = isFederated(spec) && !federation;
  const ready = !gaps.length && !blocked;

  const run = useQuery({
    queryKey: ['report-run', spec],
    queryFn: ({ signal }) => api<ReportResult>('/reports/run', 'POST', { spec }, signal),
    enabled: step === 'preview' && ready,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    // Les données d'un aperçu ne restent pas en mémoire une fois quitté.
    gcTime: 0,
  });
  const format = formatter(spec, i18n.language, t);

  const save = useMutation({
    mutationFn: ({ name, id }: { name: string; id?: string }) =>
      api<SavedReport>(id ? `/reports/${id}` : '/reports', id ? 'PUT' : 'POST', { name, spec }),
    onSuccess: (report) => {
      setSaved({ id: report.id, name: report.name });
      setNaming(null);
      void client.invalidateQueries({ queryKey: ['reports'] });
    },
  });

  const select = (value: string, aria: string, onChange: (v: string) => void, options: { value: string; text: string }[], blank = false) => (
    <select aria-label={aria} value={value} onChange={(e) => onChange(e.target.value)}>
      {blank && <option value="">—</option>}
      {options.map((o) => <option key={o.value} value={o.value}>{o.text}</option>)}
    </select>
  );
  const remove = (onClick: () => void, label = t('common.delete')) => <button type="button" aria-label={label} onClick={onClick}>×</button>;
  const replace = <T,>(list: T[], i: number, patch: Partial<T>) => list.map((row, j) => (j === i ? { ...row, ...patch } : row));
  const without = <T,>(list: T[], i: number) => list.filter((_, j) => j !== i);
  const formats = REPORT_FORMATS.map((f) => ({ value: f, text: t(`reports.formats.${f}`) }));
  const directions = [{ value: 'asc', text: t('builder.asc') }, { value: 'desc', text: t('builder.desc') }];
  const index = STEPS.indexOf(step);

  const dataStep = (
    <>
      {spec.sources.map((source, i) => (
        <SourceRow
          key={i}
          index={i}
          source={source}
          connections={connections}
          onChange={(next) => {
            // La table change : le lien sera proposé de nouveau.
            proposed.current.clear();
            setSpec((current) => replaceSource(current, i, next));
          }}
          onRemove={spec.sources.length > 1 ? () => setSpec(removeSource(spec, i)) : undefined}
        />
      ))}
      <div className="actions">
        <button
          type="button"
          disabled={spec.sources.length >= REPORT_MAX_SOURCES || spec.sources.some((s) => !s.name)}
          onClick={() => update({
            // La même connexion et la même base sont proposées : le cas le plus courant.
            sources: [...spec.sources, { ...spec.sources.at(-1)!, name: '', schema: undefined }],
            joins: [...spec.joins, { type: 'inner', on: [emptyPair()] }],
          })}
        >
          {t('reports.addSource')}
        </button>
      </div>
      {blocked && <ProNotice />}
    </>
  );

  const linksStep = (
    <>
      {!spec.joins.length && <p className="muted">{t('reports.noLinks')}</p>}
      {spec.joins.map((join, i) => {
        const setJoin = (patch: Partial<typeof join>) => update({ joins: replace(spec.joins, i, patch) });
        const name = spec.sources[i + 1]!.name ? sourceName(i + 1) : t('reports.sourceNumber', { number: i + 2 });
        return (
          <fieldset key={i}>
            <legend>{name}</legend>
            <div className="actions">
              {select(join.type, t('builder.joinType'), (type) => setJoin({ type: type as 'inner' | 'left' }), [
                { value: 'inner', text: t('reports.inner') },
                { value: 'left', text: t('reports.left') },
              ])}
            </div>
            {join.on.map((pair, n) => (
              <div className="actions" key={n}>
                {select(
                  pair.left.column ? refValue(pair.left) : '',
                  t('builder.leftColumn'),
                  (value) => setJoin({ on: replace(join.on, n, { left: value ? toRef(value) : { source: 0, column: '' } }) }),
                  fields.filter((f) => toRef(f.value).source <= i),
                  true,
                )}
                =
                {select(pair.right, t('builder.rightColumn'), (right) => setJoin({ on: replace(join.on, n, { right }) }), columnsOf(i + 1).map((c) => ({ value: c.name, text: `${name}.${c.name}` })), true)}
                {join.on.length > 1 && remove(() => setJoin({ on: without(join.on, n) }))}
              </div>
            ))}
            <div className="actions">
              <button type="button" disabled={join.on.length >= 5} onClick={() => setJoin({ on: [...join.on, emptyPair()] })}>{t('reports.addPair')}</button>
            </div>
          </fieldset>
        );
      })}
    </>
  );

  const chosen = new Set(spec.columns.map(refValue));
  const available = fields.filter((f) => !chosen.has(f.value));
  const columnsStep = (
    <>
      <fieldset>
        <legend>{t('builder.columns')}</legend>
        <div className="actions">
          {select('', t('reports.addColumn'), (value) => value && update({ columns: [...spec.columns, columnFor(value)] }), [{ value: '', text: t('reports.addColumn') }, ...available])}
          <button type="button" disabled={!available.length} onClick={() => update({ columns: [...spec.columns, ...available.map((f) => columnFor(f.value))].slice(0, 100) })}>
            {t('reports.addAll')}
          </button>
        </div>
        {spec.columns.map((column, i) => {
          const name = field(refValue(column))?.text ?? column.column;
          return (
            <div className="actions report-column" key={refValue(column)}>
              <span className="name">{name}</span>
              <input aria-label={`${t('reports.label')} ${name}`} value={column.label} onChange={(e) => update({ columns: replace(spec.columns, i, { label: e.target.value }) })} />
              {select(column.format, `${t('reports.format')} ${name}`, (value) => update({ columns: replace(spec.columns, i, { format: value as ReportColumn['format'] }) }), formats)}
              <button type="button" disabled={!i} aria-label={`${t('reports.up')} ${name}`} onClick={() => setSpec(moveColumn(spec, i, -1))}>↑</button>
              <button type="button" disabled={i === spec.columns.length - 1} aria-label={`${t('reports.down')} ${name}`} onClick={() => setSpec(moveColumn(spec, i, 1))}>↓</button>
              {remove(() => setSpec(removeColumn(spec, i)), `${t('common.delete')} ${name}`)}
            </div>
          );
        })}
      </fieldset>
      <fieldset>
        <legend>{t('builder.filters')}</legend>
        {spec.filters.map((filter, i) => (
          <div className="actions" key={i}>
            {select(refValue(filter), t('builder.filterColumn'), (value) => update({ filters: replace(spec.filters, i, toRef(value)) }), fields)}
            {select(filter.op, t('data.operator'), (op) => update({ filters: replace(spec.filters, i, { op: op as FilterOp }) }), FILTER_OPS.map((op) => ({ value: op, text: t(`ops.${op}`) })))}
            {filter.op !== 'isNull' && filter.op !== 'notNull' && (
              <input aria-label={t('data.value')} value={filter.value ?? ''} onChange={(e) => update({ filters: replace(spec.filters, i, { value: e.target.value }) })} />
            )}
            {remove(() => update({ filters: without(spec.filters, i) }))}
          </div>
        ))}
        <div className="actions">
          <button type="button" disabled={!fields.length || spec.filters.length >= 20} onClick={() => update({ filters: [...spec.filters, { ...toRef(fields[0]!.value), op: 'eq', value: '' }] })}>
            {t('data.addFilter')}
          </button>
        </div>
      </fieldset>
    </>
  );

  const groupsStep = (
    <>
      <fieldset>
        <legend>{t('reports.groups')}</legend>
        {spec.groups.map((group, i) => (
          <div className="actions" key={i}>
            {select(refValue(group), t('reports.groupBy'), (value) => update({ groups: replace(spec.groups, i, { ...columnFor(value), bucket: undefined }) }), fields)}
            {select(group.bucket ?? '', t('reports.bucket'), (bucket) => update({ groups: replace(spec.groups, i, { bucket: (bucket || undefined) as typeof group.bucket }) }), [
              { value: '', text: t('reports.buckets.value') },
              ...DATE_BUCKETS.map((b) => ({ value: b, text: t(`reports.buckets.${b}`) })),
            ])}
            {select(group.dir, t('builder.direction'), (dir) => update({ groups: replace(spec.groups, i, { dir: dir as 'asc' | 'desc' }) }), directions)}
            {remove(() => update({ groups: without(spec.groups, i) }))}
          </div>
        ))}
        <div className="actions">
          <button type="button" disabled={!fields.length || spec.groups.length >= REPORT_MAX_GROUPS} onClick={() => update({ groups: [...spec.groups, { ...columnFor(fields[0]!.value), dir: 'asc' }] })}>
            {t('reports.addGroup')}
          </button>
        </div>
      </fieldset>
      <fieldset>
        <legend>{t('reports.measures')}</legend>
        {spec.measures.map((measure, i) => (
          <div className="actions" key={i}>
            {select(measure.fn, t('builder.aggregate'), (value) => {
              const fn = value as typeof measure.fn;
              const column = measure.column === '*' && fn !== 'count' ? toRef(fields[0]!.value) : {};
              update({ measures: replace(spec.measures, i, { fn, ...column }) });
            }, REPORT_AGGREGATES.map((fn) => ({ value: fn, text: t(`reports.fn.${fn}`) })))}
            {select(
              refValue(measure),
              t('data.column'),
              (value) => update({ measures: replace(spec.measures, i, toRef(value)) }),
              measure.fn === 'count' ? [{ value: '0:*', text: t('reports.allRows') }, ...fields] : fields,
            )}
            <input aria-label={t('reports.label')} placeholder={t('reports.label')} value={measure.label} onChange={(e) => update({ measures: replace(spec.measures, i, { label: e.target.value }) })} />
            {select(measure.format, t('reports.format'), (value) => update({ measures: replace(spec.measures, i, { format: value as ReportColumn['format'] }) }), formats)}
            {remove(() => update({ measures: without(spec.measures, i) }))}
          </div>
        ))}
        <div className="actions">
          <button type="button" disabled={!fields.length || spec.measures.length >= 20} onClick={() => update({ measures: [...spec.measures, { source: 0, column: '*', fn: 'count', label: '', format: 'auto' }] })}>
            {t('reports.addMeasure')}
          </button>
        </div>
      </fieldset>
      <label className="check">
        <input type="checkbox" checked={spec.summaryOnly} onChange={(e) => update({ summaryOnly: e.target.checked })} />
        {t('reports.summaryOnly')}
      </label>
      {!spec.summaryOnly && (
        <fieldset>
          <legend>{t('reports.detailSort')}</legend>
          {spec.sort.map((sort, i) => (
            <div className="actions" key={i}>
              {select(String(sort.column), t('builder.sortColumn'), (value) => update({ sort: replace(spec.sort, i, { column: Number(value) }) }), spec.columns.map((c, n) => ({ value: String(n), text: format.columnLabel(c) })))}
              {select(sort.dir, t('builder.direction'), (dir) => update({ sort: replace(spec.sort, i, { dir: dir as 'asc' | 'desc' }) }), directions)}
              {remove(() => update({ sort: without(spec.sort, i) }))}
            </div>
          ))}
          <div className="actions">
            <button type="button" disabled={!spec.columns.length || spec.sort.length >= 5} onClick={() => update({ sort: [...spec.sort, { column: 0, dir: 'asc' }] })}>{t('builder.addSort')}</button>
          </div>
        </fieldset>
      )}
    </>
  );

  const textInput = (key: 'title' | 'subtitle' | 'footer') => (
    <Field label={t(`reports.${key}`)}>
      <input maxLength={300} value={spec[key]} onChange={(e) => update({ [key]: e.target.value })} />
    </Field>
  );
  const chartAllowed = !!spec.groups.length && !!spec.measures.length;
  const layoutStep = (
    <div className="report-layout">
      {textInput('title')}
      {textInput('subtitle')}
      {textInput('footer')}
      <Field label={t('reports.paper')}>
        <select value={spec.paper} onChange={(e) => update({ paper: e.target.value as ReportSpec['paper'] })}>
          {PAPER_SIZES.map((p) => <option key={p} value={p}>{t(`reports.papers.${p}`)}</option>)}
        </select>
      </Field>
      <Field label={t('reports.orientation')}>
        <select value={spec.landscape ? 'landscape' : 'portrait'} onChange={(e) => update({ landscape: e.target.value === 'landscape' })}>
          <option value="portrait">{t('reports.portrait')}</option>
          <option value="landscape">{t('reports.landscape')}</option>
        </select>
      </Field>
      <Field label={t('reports.currency')}>
        <select value={spec.currency} onChange={(e) => update({ currency: e.target.value as ReportSpec['currency'] })}>
          {CURRENCIES.map((c) => <option key={c}>{c}</option>)}
        </select>
      </Field>
      <Field label={t('reports.chart')} help={chartAllowed ? undefined : t('reports.chartNeeds')}>
        <select value={spec.chart?.type ?? ''} disabled={!chartAllowed} onChange={(e) => update({ chart: e.target.value ? { type: e.target.value as NonNullable<ReportSpec['chart']>['type'], measure: spec.chart?.measure ?? 0 } : undefined })}>
          <option value="">{t('reports.noChart')}</option>
          {CHART_TYPES.map((c) => <option key={c} value={c}>{t(`reports.charts.${c}`)}</option>)}
        </select>
      </Field>
      {spec.chart && (
        <Field label={t('reports.chartValue')}>
          <select value={spec.chart.measure} onChange={(e) => update({ chart: { ...spec.chart!, measure: Number(e.target.value) } })}>
            {spec.measures.map((m, i) => <option key={i} value={i}>{format.measureLabel(m)}</option>)}
          </select>
        </Field>
      )}
    </div>
  );

  const previewStep = (
    <>
      <div className="actions no-print">
        <button className="primary" disabled={!run.data} onClick={() => window.print()}>{t('reports.print')}</button>
        <button disabled={!run.data} onClick={() => saveFile(new Blob([reportCsv(spec, run.data!.root, format)], { type: 'text/csv;charset=utf-8' }), `${saved?.name ?? (spec.title || t('reports.untitled'))}.csv`)}>
          {t('reports.csv')}
        </button>
        <button disabled={!ready || run.isFetching} onClick={() => void run.refetch()}>{t('common.refresh')}</button>
        <span className="muted">{t('reports.printHelp')}</span>
      </div>
      {!!gaps.length && (
        <ul className="no-print">
          {gaps.map((g) => <li key={g}><button type="button" className="link" onClick={() => setStep(g === 'sources' ? 'data' : g)}>{t(`reports.missing.${g}`)}</button></li>)}
        </ul>
      )}
      {blocked && <ProNotice />}
      <ErrorMessage error={run.error} />
      {run.isFetching && <p className="muted no-print">{t('common.loading')}</p>}
      {run.data && ready && <ReportView spec={spec} root={run.data.root} format={format} />}
    </>
  );

  const content = { data: dataStep, links: linksStep, columns: columnsStep, groups: groupsStep, layout: layoutStep, preview: previewStep };

  return (
    <div className="report-wizard">
      <div className="actions no-print">
        <button type="button" onClick={onClose}>{t('reports.back')}</button>
        <h2>{saved?.name ?? t('reports.new')}</h2>
        <span className="spacer" />
        {save.isSuccess && <span className="success" role="status">{t('common.saved')}</span>}
        <button type="button" disabled={!!gaps.length || save.isPending} onClick={() => (saved ? save.mutate(saved) : setNaming(spec.title))}>{t('common.save')}</button>
        {saved && <button type="button" disabled={!!gaps.length} onClick={() => setNaming(saved.name)}>{t('reports.saveAs')}</button>}
      </div>
      <div className="no-print">
        <Tabs items={STEPS.map((s, i) => ({ id: s, label: `${i + 1}. ${t(`reports.steps.${s}`)}` }))} value={step} onChange={setStep} />
      </div>
      {naming === null && <ErrorMessage error={save.error} />}
      <ErrorMessage error={described.find((d) => d.error)?.error} />
      {content[step]}
      {step !== 'preview' && (
        <div className="actions no-print">
          <button type="button" disabled={!index} onClick={() => setStep(STEPS[index - 1]!)}>{t('reports.previous')}</button>
          <button type="button" className="primary" onClick={() => setStep(STEPS[index + 1]!)}>{t('reports.next')}</button>
        </div>
      )}
      {naming !== null && (
        <Modal title={t('reports.saveTitle')} onClose={() => setNaming(null)} onSubmit={() => naming.trim() && save.mutate({ name: naming.trim() })}>
          <Field label={t('reports.name')}>
            <input autoFocus required maxLength={80} value={naming} onChange={(e) => setNaming(e.target.value)} />
          </Field>
          <ErrorMessage error={save.error} />
          <div className="actions">
            <button className="primary" disabled={save.isPending}>{t('common.save')}</button>
            <button type="button" onClick={() => setNaming(null)}>{t('common.cancel')}</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
