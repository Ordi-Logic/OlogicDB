import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { QUERY_LIMITS, type ResultSet, type SavedQuery, type TableColumns } from '@ologicdb/shared/model';
import { api } from '../api';
import { Assistant } from './Assistant';
import { Icon } from './Icon';
import { Modal } from './Modal';
import { useFeature } from '../license';
import { PlanDialog } from './sql/PlanDialog';
import { ResultGrid } from './ResultGrid';
import { Split } from './Split';
import type { DatabaseTarget } from './Tree';
import { ErrorMessage, Field } from './ui';

const CodeEditor = lazy(() => import('./CodeEditor'));

const MONGO_TEMPLATE = '{\n  "collection": "",\n  "find": {},\n  "limit": 100\n}';

export function QueryTab({ target, initial, assistant }: { target: DatabaseTarget; initial?: string; assistant: boolean }) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const mongo = target.engine === 'mongodb';
  const schemaTools = useFeature('schema-tools');
  const [start] = useState(initial ?? (mongo ? MONGO_TEMPLATE : ''));
  const [text, setText] = useState(start);
  /** Nom en cours de saisie ; null : boîte fermée. (`window.prompt` n'existe pas sous Electron.) */
  const [naming, setNaming] = useState<string | null>(null);
  /** Instruction dont le plan est affiché. */
  const [explaining, setExplaining] = useState<string | null>(null);
  const [limit, setLimit] = useState<number>(QUERY_LIMITS[1]);
  const editor = useRef<{ text: () => string; setValue: (v: string) => void } | null>(null);
  const abort = useRef<AbortController | null>(null);

  const url = `/connections/${target.connectionId}`;
  const scope = ['queries', target.connectionId];
  const tables = useQuery({
    queryKey: ['tree', target.connectionId, 'schema', target.database],
    queryFn: () => api<TableColumns[]>(`${url}/schema?db=${encodeURIComponent(target.database)}`),
  });
  const queries = useQuery({ queryKey: scope, queryFn: () => api<SavedQuery[]>(`${url}/queries`), staleTime: 0 });

  const run = useMutation({
    mutationFn: (query: string) => {
      abort.current = new AbortController();
      return api<{ sets: ResultSet[]; durationMs: number }>(`${url}/query`, 'POST', { db: target.database, text: query, limit }, abort.current.signal);
    },
    // La requête a pu écrire : les données et l'historique affichés sont périmés.
    onSettled: () => {
      void client.invalidateQueries({ queryKey: scope });
      void client.invalidateQueries({ queryKey: ['data', target.connectionId] });
    },
  });
  const save = useMutation({
    mutationFn: (name: string) => api(`${url}/queries`, 'POST', { db: target.database, text, name }),
    onSuccess: () => client.invalidateQueries({ queryKey: scope }),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`${url}/queries/${id}`, 'DELETE'),
    onSuccess: () => client.invalidateQueries({ queryKey: scope }),
  });

  const execute = (query = editor.current?.text() ?? text) => {
    if (query.trim() && !run.isPending) run.mutate(query);
  };

  const list = (items: SavedQuery[], title: string) => (
    <details>
      <summary>{title} ({items.length})</summary>
      <ul>
        {items.map((q) => (
          <li key={q.id}>
            <button
              className="query-entry"
              title={q.text}
              onClick={() => {
                editor.current?.setValue(q.text);
                setText(q.text);
              }}
            >
              {q.name ?? q.text.slice(0, 120)}
            </button>
            <small>{q.database}{q.name ? '' : ` · ${new Date(q.at).toLocaleString(i18n.language)}${q.ok === false ? ` · ${t('query.failed')}` : ''}`}</small>
            {q.name && (
              <button aria-label={`${t('common.delete')} ${q.name}`} onClick={() => window.confirm(t('query.confirmDelete', { name: q.name })) && remove.mutate(q.id)}>×</button>
            )}
          </li>
        ))}
      </ul>
    </details>
  );

  return (
    <Split name="query" className="query flush" top={
    <>
      <div className="actions">
        <button className="primary" onClick={() => execute()} disabled={run.isPending} title="Ctrl+Enter">{t('query.run')}</button>
        {run.isPending && <button onClick={() => abort.current?.abort()}>{t('query.cancel')}</button>}
        {!mongo && (
          <button disabled={!schemaTools || !text.trim()} title={schemaTools ? undefined : t('license.required')} onClick={() => setExplaining(editor.current?.text() ?? text)}>
            {!schemaTools && <Icon name="lock" />}
            {t('plan.explain')}
          </button>
        )}
        <button
          disabled={!text.trim()}
          onClick={() => setNaming('')}
        >
          {t('common.save')}
        </button>
        <label className="check">
          {t('query.limit')}
          <select value={limit} onChange={(e) => setLimit(Number(e.target.value))}>
            {QUERY_LIMITS.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        {mongo && <small>{t('query.mongoHelp')}</small>}
      </div>
      {assistant && (
        <Assistant
          url={url}
          database={target.database}
          onQuery={(query) => {
            editor.current?.setValue(query);
            setText(query);
          }}
        />
      )}
      {explaining !== null && <PlanDialog url={url} database={target.database} text={explaining} onClose={() => setExplaining(null)} />}
      {naming !== null && (
        <Modal
          title={t('common.save')}
          onClose={() => setNaming(null)}
          onSubmit={() => {
            if (!naming.trim()) return;
            save.mutate(naming.trim());
            setNaming(null);
          }}
        >
          <Field label={t('query.namePrompt')}>
            <input value={naming} maxLength={80} required autoFocus onChange={(e) => setNaming(e.target.value)} />
          </Field>
          <div className="actions">
            <button className="primary">{t('common.save')}</button>
            <button type="button" onClick={() => setNaming(null)}>{t('common.cancel')}</button>
          </div>
        </Modal>
      )}
      <Suspense fallback={<p>{t('common.loading')}</p>}>
        <CodeEditor
          // L'éditeur se charge à la demande : un texte reçu entre-temps ne doit pas se perdre.
          initial={text}
          language={mongo ? 'json' : 'sql'}
          tables={tables.data ?? []}
          label={t('query.editor')}
          onChange={setText}
          onRun={execute}
          handle={editor}
        />
      </Suspense>
      <div className="query-lists">
        {list(queries.data?.filter((q) => q.name) ?? [], t('query.saved'))}
        {list(queries.data?.filter((q) => !q.name) ?? [], t('query.history'))}
      </div>
      <ErrorMessage error={queries.error ?? save.error ?? remove.error} />
    </>
    }>
      {!run.data && !run.error && !run.isPending && <p className="muted">{t('split.pending')}</p>}
      {run.isPending && <p>{t('query.running')}</p>}
      {run.error?.name === 'AbortError' ? <p className="muted">{t('query.cancelled')}</p> : <ErrorMessage error={run.error} />}
      {run.data && (
        <>
          <p className="muted">{t('query.duration', { count: run.data.durationMs })}</p>
          {run.data.sets.map((set, i) => <ResultGrid key={i} set={set} />)}
        </>
      )}
    </Split>
  );
}
