import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AGGREGATE_LIMITS, WRITE_STAGES, type MongoAggregateResult, type MongoField } from '@ologicdb/shared/model';
import { api } from '../../api';
import { useStored } from '../../useStored';
import { Icon } from '../Icon';
import { params, type ObjectTarget } from '../Tree';
import { ErrorMessage } from '../ui';
import { columnsOf, JsonView, NO_PREFS, TableView, TreeView, type ColumnPrefs } from './DocumentViews';
import type { Json } from './format';

const CodeEditor = lazy(() => import('../CodeEditor'));
const VIEWS = ['table', 'tree', 'json'] as const;
const STAGES = ['$match', '$group', '$sort', '$limit', '$skip', '$project', '$lookup', '$unwind', '$addFields', '$count', '$facet', '$out', '$merge',
  '$sum', '$avg', '$min', '$max', '$first', '$last', '$push', '$addToSet', '$gt', '$gte', '$lt', '$lte', '$in', '$eq', '$ne', '$and', '$or'];

interface Entry {
  id: string;
  pipeline: string;
  label?: string;
  at: number;
  ok?: boolean;
}

/** Cherche une étape d'écriture ; le serveur vérifie lui-même les droits. */
const writes = (pipeline: string) => WRITE_STAGES.some((stage) => pipeline.includes(`"${stage}"`));

export function AggregateTab({ target, userId }: { target: ObjectTarget; userId: string }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [text, setText] = useState('[\n  { "$match": {} }\n]');
  const [limit, setLimit] = useState(1000);
  const [view, setView] = useStored<(typeof VIEWS)[number]>(`mongo-aggregate-view:${userId}`, 'table');
  const [prefs, setPrefs] = useState<ColumnPrefs>(NO_PREFS);
  const [name, setName] = useState('');
  const editor = useRef<{ text: () => string; setValue: (v: string) => void } | null>(null);
  const controller = useRef<AbortController | null>(null);

  const url = `/connections/${target.connectionId}/mongo`;
  const object = { db: target.database, name: target.name };
  const key = ['aggregations', target.connectionId, target.database, target.name];
  const saved = useQuery({ queryKey: key, queryFn: () => api<Entry[]>(`${url}/aggregations?${params(object)}`) });
  const fields = useQuery({
    queryKey: ['data', target.connectionId, target.database, undefined, target.name, 'fields'],
    queryFn: () => api<MongoField[]>(`${url}/fields?${params(object)}`),
  });
  const run = useMutation({
    mutationFn: (pipeline: string) => {
      controller.current = new AbortController();
      return api<MongoAggregateResult>(`${url}/aggregate`, 'POST', { ...object, pipeline, limit }, controller.current.signal);
    },
    onSettled: (_data, _error, pipeline) => {
      void client.invalidateQueries({ queryKey: key });
      // $out et $merge changent l'arbre et les données.
      if (writes(pipeline)) for (const scope of ['tree', 'data']) void client.invalidateQueries({ queryKey: [scope, target.connectionId] });
    },
  });
  const favorite = useMutation({
    mutationFn: () => api(`${url}/aggregations`, 'POST', { ...object, pipeline: text, label: name }),
    onSuccess: async () => {
      setName('');
      await client.invalidateQueries({ queryKey: key });
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/connections/${target.connectionId}/queries/${id}`, 'DELETE'),
    onSuccess: () => client.invalidateQueries({ queryKey: key }),
  });

  const execute = (pipeline = editor.current?.text() ?? text) => {
    if (run.isPending || !pipeline.trim()) return;
    if (writes(pipeline) && !window.confirm(t('mongo.confirmWrite'))) return;
    run.mutate(pipeline);
  };
  const load = (pipeline: string) => {
    setText(pipeline);
    editor.current?.setValue(pipeline);
  };

  const docs = useMemo(() => (run.data?.documents ?? []).map((d) => JSON.parse(d) as Json), [run.data]);
  const columns = columnsOf(docs, prefs);
  const favorites = saved.data?.filter((e) => e.label) ?? [];
  const history = saved.data?.filter((e) => !e.label) ?? [];
  const list = (title: string, entries: Entry[]) => (
    <details>
      <summary>{title} ({entries.length})</summary>
      <ul>
        {entries.map((e) => (
          <li key={e.id}>
            <button className="query-entry" title={e.pipeline} onClick={() => load(e.pipeline)}>
              {e.label ?? e.pipeline.replace(/\s+/g, ' ')}
            </button>
            <small className={e.ok === false ? 'error' : 'muted'}>{new Date(e.at).toLocaleString()}</small>
            <button className="icon-button" aria-label={`${t('common.delete')} ${e.label ?? e.pipeline}`} onClick={() => remove.mutate(e.id)}><Icon name="trash" /></button>
          </li>
        ))}
      </ul>
    </details>
  );

  return (
    <div className="data aggregate">
      <Suspense fallback={<p>{t('common.loading')}</p>}>
        <CodeEditor
          initial={text}
          language="json"
          tables={[]}
          completions={[...STAGES, ...(fields.data ?? []).flatMap((f) => [f.path, `$${f.path}`])]}
          label={t('mongo.pipeline')}
          onChange={setText}
          onRun={execute}
          handle={editor}
        />
      </Suspense>
      <div className="actions">
        <button className="primary" disabled={run.isPending} onClick={() => execute()}>{t('query.run')}</button>
        {run.isPending && <button onClick={() => controller.current?.abort()}>{t('query.cancel')}</button>}
        <select aria-label={t('mongo.resultLimit')} value={limit} onChange={(e) => setLimit(Number(e.target.value))}>
          {AGGREGATE_LIMITS.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
        <span className="spacer" />
        <input aria-label={t('mongo.favoriteName')} placeholder={t('mongo.favoriteName')} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
        <button disabled={!name.trim() || favorite.isPending} onClick={() => favorite.mutate()}>{t('mongo.addFavorite')}</button>
      </div>
      <div className="query-lists">
        {list(t('mongo.favorites'), favorites)}
        {list(t('mongo.history'), history)}
      </div>
      <ErrorMessage error={(run.error?.name === 'AbortError' ? null : run.error) ?? favorite.error ?? remove.error ?? saved.error} />
      {run.data && (
        <>
          <div className="actions">
            {VIEWS.map((v) => (
              <button key={v} className="toggle-button" aria-pressed={view === v} onClick={() => setView(v)}>{t(`mongo.view.${v}`)}</button>
            ))}
            <span className="spacer" />
            <span>{t('mongo.results', { count: docs.length, ms: run.data.durationMs })}</span>
            {run.data.truncated && <span className="error">{t('query.truncated')}</span>}
          </div>
          {view === 'table' && <TableView rows={docs} columns={columns} prefs={prefs} onPrefs={setPrefs} sort={[]} />}
          {view === 'tree' && <TreeView docs={docs} />}
          {view === 'json' && <JsonView texts={run.data.documents} />}
        </>
      )}
    </div>
  );
}
