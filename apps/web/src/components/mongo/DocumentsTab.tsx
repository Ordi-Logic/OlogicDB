import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EXPORT_MAX_ROWS, MONGO_PAGE_SIZES, type MongoField, type MongoFindResult, type MongoSort } from '@ologicdb/shared/model';
import { api, download } from '../../api';
import { useStored } from '../../useStored';
import { Icon } from '../Icon';
import { ImportDialog } from '../ImportDialog';
import { DocumentEditor } from '../RowEditor';
import { params, type ObjectTarget } from '../Tree';
import { ErrorMessage } from '../ui';
import { columnsOf, flatten, JsonView, moved, NO_PREFS, TableView, TreeView, type ColumnPrefs } from './DocumentViews';
import { FilterBar } from './FilterBar';
import type { Json } from './format';

const VIEWS = ['table', 'tree', 'json'] as const;
type Editing = { index: number | null } | null;

export function DocumentsTab({ target, userId, canWrite }: { target: ObjectTarget; userId: string; canWrite: boolean }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [applied, setApplied] = useState('');
  const [sort, setSort] = useState<MongoSort[]>([]);
  const [limit, setLimit] = useStored<number>(`mongo-page-size:${userId}`, 50);
  const [offset, setOffset] = useState(0);
  const [view, setView] = useStored<(typeof VIEWS)[number]>(`mongo-view:${userId}`, 'table');
  const [prefs, setPrefs] = useStored<ColumnPrefs>(`mongo-columns:${userId}:${JSON.stringify([target.connectionId, target.database, target.name])}`, NO_PREFS);
  const [editing, setEditing] = useState<Editing>(null);
  const [importing, setImporting] = useState(false);
  /** Position de début de chaque page déjà atteinte, pour les lire sans les recompter. */
  const cursors = useRef(new Map<number, string>());

  const url = `/connections/${target.connectionId}`;
  const object = { db: target.database, name: target.name };
  const scope = ['data', target.connectionId, target.database, undefined, target.name];
  const query = useQuery({
    queryKey: [...scope, 'find', applied, sort, limit, offset],
    queryFn: () => api<MongoFindResult>(`${url}/mongo/find`, 'POST', { ...object, filter: applied, sort, limit, offset, after: cursors.current.get(offset) }),
    placeholderData: keepPreviousData,
    staleTime: 0,
  });
  const count = useQuery({
    queryKey: [...scope, 'count', applied],
    queryFn: () => api<{ count: number }>(`${url}/mongo/count`, 'POST', { ...object, filter: applied }),
  });
  const fields = useQuery({ queryKey: [...scope, 'fields'], queryFn: () => api<MongoField[]>(`${url}/mongo/fields?${params(object)}`) });
  const page = query.data;
  const docs = useMemo(() => (page?.documents ?? []).map((d) => JSON.parse(d) as Json), [page]);
  const rows = useMemo(() => (prefs.flat ? docs.map((d) => flatten(d)) : docs), [docs, prefs.flat]);
  const columns = columnsOf(rows, prefs);

  const exporting = useMutation({
    mutationFn: (format: 'csv' | 'json') => download(`${url}/mongo/export`, { ...object, filter: applied, sort, format }, `${target.name}.${format}`),
  });
  const write = useMutation({
    mutationFn: ({ method, body }: { method: string; body: object }) => api(`${url}/rows`, method, { ...object, ...body }),
    onSuccess: async () => {
      setEditing(null);
      cursors.current.clear();
      await client.invalidateQueries({ queryKey: scope });
    },
  });

  const restart = () => {
    cursors.current.clear();
    setOffset(0);
  };
  const toggleSort = (field: string, add: boolean) => {
    const current = sort.find((s) => s.field === field)?.dir;
    const dir = current === 'asc' ? 'desc' : 'asc';
    const next = current === 'desc' ? null : { field, dir } as MongoSort;
    if (!add) setSort(next ? [next] : []);
    else if (!next) setSort(sort.filter((s) => s.field !== field));
    else setSort(current ? sort.map((s) => (s.field === field ? next : s)) : [...sort, next]);
    restart();
  };
  const go = (next: number) => {
    if (next > offset && page?.next) cursors.current.set(next, page.next);
    setOffset(next);
  };

  // Les documents d'une vue sont en lecture seule.
  const editable = canWrite && target.kind !== 'view';
  const rowEditable = (i: number) => editable && !!page?.keys[i];
  const openEditor = (index: number | null) => {
    write.reset();
    setEditing({ index });
  };
  const edit = (i: number) => rowEditable(i) && openEditor(i);
  const actions = editable
    ? (i: number) =>
        rowEditable(i) && (
          <>
            <button aria-label={`${t('common.edit')} ${offset + i + 1}`} title={t('common.edit')} onClick={() => openEditor(i)}><Icon name="edit" /></button>
            <button
              className="danger"
              aria-label={`${t('common.delete')} ${offset + i + 1}`}
              title={t('common.delete')}
              onClick={() => window.confirm(t('data.confirmDelete')) && write.mutate({ method: 'DELETE', body: { key: page!.keys[i] } })}
            >
              <Icon name="trash" />
            </button>
          </>
        )
    : undefined;

  return (
    <div className="data">
      <FilterBar
        fields={fields.data ?? []}
        applied={applied}
        onApply={(filter) => {
          setApplied(filter);
          restart();
          // Même filtre réappliqué : relire.
          if (filter === applied) void client.invalidateQueries({ queryKey: scope });
        }}
      />

      <div className="actions toolbar">
        {editable && <button onClick={() => openEditor(null)}>{t('data.addDocument')}</button>}
        {editable && <button onClick={() => setImporting(true)}>{t('admin.import')}</button>}
        <button onClick={() => { cursors.current.clear(); void client.invalidateQueries({ queryKey: scope }); }}>{t('common.refresh')}</button>
        <button onClick={() => exporting.mutate('csv')} disabled={exporting.isPending}>{t('data.exportCsv')}</button>
        <button onClick={() => exporting.mutate('json')} disabled={exporting.isPending}>{t('data.exportJson')}</button>
        <span className="spacer" />
        <span>{count.data ? t('data.total', { count: count.data.count }) : count.error ? t('mongo.unknownTotal') : t('common.loading')}</span>
        <select aria-label={t('data.pageSize')} value={limit} onChange={(e) => { setLimit(Number(e.target.value)); restart(); }}>
          {MONGO_PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
        <button aria-label={t('data.previous')} disabled={offset === 0} onClick={() => go(Math.max(0, offset - limit))}>‹</button>
        <span>{docs.length ? `${offset + 1}–${offset + docs.length}` : '0'}</span>
        <button aria-label={t('data.next')} disabled={!page?.hasMore || query.isPlaceholderData} onClick={() => go(offset + limit)}>›</button>
      </div>

      <div className="actions">
        {VIEWS.map((v) => (
          <button key={v} className="toggle-button" aria-pressed={view === v} onClick={() => setView(v)}>{t(`mongo.view.${v}`)}</button>
        ))}
        {view === 'table' && (
          <>
            <label className="check">
              <input type="checkbox" checked={prefs.flat} onChange={(e) => setPrefs({ ...prefs, flat: e.target.checked })} /> {t('mongo.flat')}
            </label>
            <details className="column-menu">
              <summary>{t('mongo.columns')}</summary>
              <ul>
                {columns.map((c, i) => (
                  <li key={c}>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={!prefs.hidden.includes(c)}
                        onChange={(e) => setPrefs({ ...prefs, hidden: e.target.checked ? prefs.hidden.filter((h) => h !== c) : [...prefs.hidden, c] })}
                      />
                      {c}
                    </label>
                    <button aria-label={`${t('mongo.moveUp')} ${c}`} disabled={i === 0} onClick={() => setPrefs({ ...prefs, order: moved(columns, c, i - 1) })}>↑</button>
                    <button aria-label={`${t('mongo.moveDown')} ${c}`} disabled={i === columns.length - 1} onClick={() => setPrefs({ ...prefs, order: moved(columns, c, i + 1) })}>↓</button>
                  </li>
                ))}
              </ul>
              <button onClick={() => setPrefs({ ...NO_PREFS, flat: prefs.flat })}>{t('mongo.resetColumns')}</button>
            </details>
          </>
        )}
      </div>

      <ErrorMessage error={query.error ?? exporting.error ?? (editing ? null : write.error)} />
      {exporting.data?.truncated && <p className="error">{t('data.truncatedExport', { count: EXPORT_MAX_ROWS })}</p>}
      {query.isPending && <p>{t('common.loading')}</p>}
      {editable && page?.keys.some((k) => !k) && <p className="muted">{t('mongo.notEditable')}</p>}

      {page && view === 'table' && (
        <TableView rows={rows} columns={columns} prefs={prefs} onPrefs={setPrefs} sort={sort} onSort={toggleSort} actions={actions} onEdit={edit} />
      )}
      {page && view === 'tree' && <TreeView key={`${offset} ${applied}`} docs={docs} actions={actions} />}
      {page && view === 'json' && <JsonView texts={page.documents} actions={actions} />}

      {importing && (
        <ImportDialog url={url} object={object} documents onClose={() => setImporting(false)} onDone={() => void client.invalidateQueries({ queryKey: scope })} />
      )}
      {editing && page && (
        <DocumentEditor
          title={t(editing.index === null ? 'data.addDocument' : 'data.editDocument')}
          initial={editing.index === null ? '{\n  \n}' : page.documents[editing.index]!}
          error={write.error}
          busy={write.isPending}
          onClose={() => setEditing(null)}
          onSave={(document) =>
            editing.index === null
              ? write.mutate({ method: 'POST', body: { document } })
              : write.mutate({ method: 'PATCH', body: { key: page.keys[editing.index], original: page.documents[editing.index], document } })
          }
        />
      )}
    </div>
  );
}
