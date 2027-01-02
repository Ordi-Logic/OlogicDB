import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AGGREGATE_LIMITS, WRITE_STAGES, type MongoAggregateResult, type MongoField } from '@ologicdb/shared/model';
import { api } from '../../api';
import { useStored } from '../../useStored';
import { params, type ObjectTarget } from '../Tree';
import { Split } from '../Split';
import { ErrorMessage, Tabs } from '../ui';
import { columnsOf, JsonView, NO_PREFS, TableView, TreeView, ViewSwitch, type ColumnPrefs, type View } from './DocumentViews';
import type { Json } from './format';
import { PipelineBuilder, toPipeline, toStages, type Stage } from './PipelineBuilder';
import { SavedList, type Entry } from './SavedList';

const CodeEditor = lazy(() => import('../CodeEditor'));
const STAGES = ['$match', '$group', '$sort', '$limit', '$skip', '$project', '$lookup', '$unwind', '$addFields', '$count', '$facet', '$out', '$merge',
  '$sum', '$avg', '$min', '$max', '$first', '$last', '$push', '$addToSet', '$gt', '$gte', '$lt', '$lte', '$in', '$eq', '$ne', '$and', '$or'];

/** Cherche une étape d'écriture ; le serveur vérifie lui-même les droits. */
const writes = (pipeline: string) => WRITE_STAGES.some((stage) => pipeline.includes(`"${stage}"`));

export function AggregateTab({ target, userId }: { target: ObjectTarget; userId: string }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [text, setText] = useState('[\n  { "$match": {} }\n]');
  const [limit, setLimit] = useState(1000);
  const [view, setView] = useStored<View>(`mongo-aggregate-view:${userId}`, 'table');
  const [prefs, setPrefs] = useState<ColumnPrefs>(NO_PREFS);
  const [name, setName] = useState('');
  const editor = useRef<{ text: () => string; setValue: (v: string) => void } | null>(null);
  const controller = useRef<AbortController | null>(null);

  const url = `/connections/${target.connectionId}/mongo`;
  const object = { db: target.database, name: target.name };
  const key = ['aggregations', target.connectionId, target.database, target.name];
  const saved = useQuery({ queryKey: key, queryFn: async () =>
    (await api<(Omit<Entry, 'text'> & { pipeline: string })[]>(`${url}/aggregations?${params(object)}`)).map((e): Entry => ({ ...e, text: e.pipeline })) });
  const [stages, setStages] = useState<Stage[] | null>(null);
  const [unreadable, setUnreadable] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const collections = useQuery({
    queryKey: ['tree', target.connectionId, 'collections', target.database],
    queryFn: () => api<{ collections: { name: string }[] }>(`${url}/collections?${params({ db: target.database })}`),
    enabled: !!stages,
  });
  const preview = useMutation({
    mutationFn: (pipeline: string) => api<MongoAggregateResult>(`${url}/aggregate`, 'POST', { ...object, pipeline, preview: true }),
    onSuccess: () => run.reset(),
  });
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
    mutationFn: () => api(`${url}/aggregations`, 'POST', { ...object, pipeline: current(), label: name }),
    onSuccess: async () => {
      setName('');
      await client.invalidateQueries({ queryKey: key });
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/connections/${target.connectionId}/queries/${id}`, 'DELETE'),
    onSuccess: () => client.invalidateQueries({ queryKey: key }),
  });

  const current = () => (stages ? toPipeline(stages) : (editor.current?.text() ?? text));
  const execute = (pipeline = current()) => {
    if (run.isPending || !pipeline.trim() || (stages && !form.current?.reportValidity())) return;
    if (writes(pipeline) && !window.confirm(t('mongo.confirmWrite'))) return;
    preview.reset();
    run.mutate(pipeline);
  };
  const load = (pipeline: string) => {
    setText(pipeline);
    editor.current?.setValue(pipeline);
    if (stages) setStages(toStages(pipeline));
  };
  const toVisual = () => {
    const next = toStages(current());
    setUnreadable(!next);
    if (!next) return;
    setText(current());
    // Texte inchangé depuis la dernière fois : les étapes désactivées sont retrouvées.
    setStages(kept.current && toPipeline(kept.current) === toPipeline(next) ? kept.current : next);
  };
  const toJson = () => {
    if (!stages) return;
    kept.current = stages;
    setText(toPipeline(stages));
    setStages(null);
  };
  const kept = useRef<Stage[] | null>(null);

  const result = preview.data ?? run.data;
  const docs = useMemo(() => (result?.documents ?? []).map((d) => JSON.parse(d) as Json), [result]);
  const columns = columnsOf(docs, prefs);
  const favorites = saved.data?.filter((e) => e.label) ?? [];
  const history = saved.data?.filter((e) => !e.label) ?? [];
  return (
    <Split name="aggregate" className="data aggregate flush" top={
    <>
      <div className="actions">
        <Tabs items={[{ id: 'visual', label: t('mongo.visual') }, { id: 'json', label: 'JSON' }]} value={stages ? 'visual' : 'json'} onChange={(m) => (m === 'visual' ? toVisual() : toJson())} />
        {unreadable && <small className="error" role="alert">{t('mongo.badPipeline')}</small>}
      </div>
      {stages ? (
        <form ref={form} onSubmit={(e) => { e.preventDefault(); execute(); }}>
          <PipelineBuilder
            stages={stages}
            fields={fields.data ?? []}
            collections={collections.data?.collections.map((c) => c.name) ?? []}
            onChange={(next) => { setStages(next); preview.reset(); }}
            onPreview={(i) => form.current?.reportValidity() && preview.mutate(toPipeline(stages.slice(0, i + 1)))}
          />
        </form>
      ) : (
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
      )}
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
        <SavedList title={t('mongo.favorites')} entries={favorites} onLoad={load} onRemove={(id) => remove.mutate(id)} />
        <SavedList title={t('mongo.history')} entries={history} onLoad={load} onRemove={(id) => remove.mutate(id)} />
      </div>
    </>
    }>
      {!result && !run.error && !preview.error && <p className="muted">{t(run.isPending || preview.isPending ? 'query.running' : 'split.pending')}</p>}
      <ErrorMessage error={(run.error?.name === 'AbortError' ? null : run.error) ?? favorite.error ?? preview.error ?? remove.error ?? saved.error} />
      {result && (
        <>
          <div className="actions">
            <span className="spacer" />
            <span>{preview.data ? t('mongo.previewed', { count: docs.length }) : t('mongo.results', { count: docs.length, ms: result.durationMs })}</span>
            {result.truncated && <span className="error">{t('query.truncated')}</span>}
            <ViewSwitch value={view} onChange={setView} />
          </div>
          {view === 'table' && <TableView rows={docs} columns={columns} prefs={prefs} onPrefs={setPrefs} sort={[]} />}
          {view === 'tree' && <TreeView docs={docs} />}
          {view === 'json' && <JsonView texts={result.documents} />}
        </>
      )}
    </Split>
  );
}
