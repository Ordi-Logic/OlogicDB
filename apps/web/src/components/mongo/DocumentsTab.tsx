import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { MONGO_PAGE_SIZES, wrapperOf, type MongoField, type MongoFindResult, type MongoInfo, type MongoSort, type MongoTrash } from '@ologicdb/shared/model';
import { api, download } from '../../api';
import { useStored } from '../../useStored';
import { Icon } from '../Icon';
import { DocumentEditor } from '../RowEditor';
import { Split } from '../Split';
import { params, type ObjectTarget } from '../Tree';
import { ErrorMessage } from '../ui';
import { columnsOf, flatten, JsonView, moved, NO_PREFS, TableView, TreeView, valueAt, ViewSwitch, type ColumnPrefs, type View } from './DocumentViews';
import { BulkDialog, type BulkTarget } from './BulkDialog';
import type { Schema } from './DocumentForm';
import { ExplainDialog } from './ExplainDialog';
import { ImportDocuments } from './ImportDocuments';
import { SavedFilters, useSavedFilters } from './SavedFilters';
import { ContextMenu, copyText, FieldDialog, type Change } from './FieldTools';
import { FilterBar } from './FilterBar';
import type { Json } from './format';
import { useFeature } from '../../license';

/** `copy` : document de départ d'une duplication. */
type Editing = { index: number | null; copy?: string } | null;
type Menu = { x: number; y: number; index: number; path: string } | null;
/** `index` : champ d'un document ; sinon, la sélection. */
type Fielding = { index?: number; path?: string; initial?: string } | null;

/** Le document sans son `_id`, pour en créer un autre. */
function withoutId(text: string): string {
  const { _id, ...rest } = JSON.parse(text) as Json;
  return JSON.stringify(rest, null, 2);
}

/** `_id` saisi différent de celui d'origine ; faux si le texte n'est pas lisible. */
function changesId(text: string, original: string): boolean {
  try {
    const { _id } = JSON.parse(text) as Json;
    return _id !== undefined && JSON.stringify(_id) !== JSON.stringify((JSON.parse(original) as Json)._id);
  } catch {
    return false;
  }
}

export function DocumentsTab({ target, userId, canWrite, filter: requested }: {
  target: ObjectTarget; userId: string; canWrite: boolean; /** Filtre demandé par un autre onglet. */ filter?: { text: string };
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [applied, setApplied] = useState(requested?.text ?? '');
  /** Change pour recréer la barre de filtre avec un filtre rechargé. */
  const [filterKey, setFilterKey] = useState(0);
  const saved = useSavedFilters(target);
  const [filtering, setFiltering] = useState(false);
  const [sort, setSort] = useState<MongoSort[]>([]);
  const [limit, setLimit] = useStored<number>(`mongo-page-size:${userId}`, 50);
  const [offset, setOffset] = useState(0);
  const [view, setView] = useStored<View>(`mongo-view:${userId}`, 'table');
  const [prefs, setPrefs] = useStored<ColumnPrefs>(`mongo-columns:${userId}:${JSON.stringify([target.connectionId, target.database, target.name])}`, NO_PREFS);
  const [editing, setEditing] = useState<Editing>(null);
  const [importing, setImporting] = useState(false);
  const [bulk, setBulk] = useState<{ remove: boolean; selection: BulkTarget } | null>(null);
  const [explaining, setExplaining] = useState(false);
  const schemaTools = useFeature('schema-tools');
  const [menu, setMenu] = useState<Menu>(null);
  /** Position du menu des autres actions, s'il est ouvert. */
  const [more, setMore] = useState<{ x: number; y: number } | null>(null);
  const [fielding, setFielding] = useState<Fielding>(null);
  /** Documents cochés, désignés par leur `_id` pour survivre à une relecture. */
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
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
  // Le schéma de validation guide le formulaire ; sans les droits de le lire, on s'en passe.
  const info = useQuery({ queryKey: [...scope, 'info'], queryFn: () => api<MongoInfo>(`${url}/mongo/info?${params(object)}`), enabled: !!editing });
  const schema = info.data ? (JSON.parse(info.data.options) as { validator?: { $jsonSchema?: Schema } }).validator?.$jsonSchema : undefined;
  const trash = useQuery({ queryKey: [...scope, 'trash', 'status'], queryFn: () => api<MongoTrash>(`${url}/mongo/trash?${params(object)}&limit=1`), enabled: canWrite, staleTime: 0 });
  const trashed = trash.data?.days != null;
  const page = query.data;
  const docs = useMemo(() => (page?.documents ?? []).map((d) => JSON.parse(d) as Json), [page]);
  const rows = useMemo(() => (prefs.flat ? docs.map((d) => flatten(d)) : docs), [docs, prefs.flat]);
  const columns = columnsOf(rows, prefs);
  const shown = columns.filter((c) => !prefs.hidden.includes(c)).length;
  const columnMenu = useRef<HTMLDetailsElement>(null);
  // Le menu des colonnes se ferme en cliquant ailleurs ou avec Échap.
  useEffect(() => {
    const close = (e: Event) => {
      const menu = columnMenu.current;
      if (!menu?.open) return;
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !menu.contains(e.target as Node)) menu.open = false;
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, []);

  const exporting = useMutation({
    mutationFn: (format: 'csv' | 'json' | 'ndjson') => download(`${url}/mongo/export`, { ...object, filter: applied, sort, format }, `${target.name}.${format}`),
  });
  const write = useMutation({
    mutationFn: ({ method, path = 'rows', body }: { method: string; path?: string; body: object }) =>
      api(`${url}/${path}`, method, { ...object, ...body }),
    onSuccess: async () => {
      setEditing(null);
      setFielding(null);
      setSelected(new Set());
      cursors.current.clear();
      await client.invalidateQueries({ queryKey: scope });
    },
  });

  const reload = () => {
    setSelected(new Set());
    cursors.current.clear();
    void client.invalidateQueries({ queryKey: scope });
  };
  const restart = () => {
    setSelected(new Set());
    cursors.current.clear();
    setOffset(0);
  };
  const load = (filter: string) => {
    setApplied(filter);
    setFilterKey((k) => k + 1);
    restart();
  };
  // Nouvelle demande d'un autre onglet alors que celui-ci est déjà ouvert.
  const [seen, setSeen] = useState(requested);
  if (requested !== seen) {
    setSeen(requested);
    if (requested) load(requested.text);
  }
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
    setSelected(new Set());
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
  const chosen = (page?.keys ?? []).filter((k) => k && selected.has(k._id));
  const toggle = (id: string) => {
    const next = new Set(selected);
    if (!next.delete(id)) next.add(id);
    setSelected(next);
  };
  const select = editable
    ? (i: number) => {
        const id = page?.keys[i]?._id;
        return id !== undefined && <input type="checkbox" aria-label={`${t('mongo.select')} ${offset + i + 1}`} checked={selected.has(id)} onChange={() => toggle(id)} />;
      }
    : undefined;

  const openMenu = (index: number, path: string, event: MouseEvent) => {
    event.preventDefault();
    write.reset();
    setMenu({ x: event.clientX, y: event.clientY, index, path });
  };
  const menuItems = ({ index, path }: NonNullable<Menu>) => {
    const value = valueAt(docs[index]!, path);
    const changeable = rowEditable(index) && path !== '_id' && !path.startsWith('_id.');
    return [
      { label: t('mongo.copy'), run: () => copyText(typeof value === 'string' ? value : JSON.stringify(value ?? null)) },
      ...(changeable
        ? [
            { label: t('mongo.editField'), run: () => setFielding({ index, path, initial: JSON.stringify(value ?? null, null, wrapperOf(value) ? 0 : 2) }) },
            {
              label: t('mongo.removeField'),
              danger: true,
              run: () => window.confirm(t('mongo.confirmUnset', { field: path })) && write.mutate({ method: 'POST', path: 'mongo/modify', body: { keys: [page!.keys[index]], unset: path } }),
            },
          ]
        : []),
    ];
  };
  const moreItems = [
    ...(editable ? [{ label: t('admin.import'), run: () => setImporting(true) }] : []),
    ...([['csv', 'data.exportCsv'], ['json', 'data.exportJson'], ['ndjson', 'mongo.exportNdjson']] as const).map(([format, label]) => (
      { label: t(label), disabled: exporting.isPending, run: () => exporting.mutate(format) }
    )),
    ...(editable
      ? [
          { label: t('mongo.bulkEdit'), run: () => setBulk({ remove: false, selection: { filter: applied } }) },
          { label: t('mongo.deleteByFilter'), danger: true, run: () => setBulk({ remove: true, selection: { filter: applied } }) },
        ]
      : []),
  ];
  const save = (change: Change) => {
    const keys = fielding?.index === undefined ? chosen : [page!.keys[fielding.index]];
    write.mutate({ method: 'POST', path: 'mongo/modify', body: { keys, ...change } });
  };

  const actions = editable
    ? (i: number) =>
        rowEditable(i) && (
          <>
            <button aria-label={`${t('common.edit')} ${offset + i + 1}`} title={t('common.edit')} onClick={() => openEditor(i)}><Icon name="edit" /></button>
            <button
              aria-label={`${t('mongo.duplicate')} ${offset + i + 1}`}
              title={t('mongo.duplicate')}
              onClick={() => {
                write.reset();
                setEditing({ index: null, copy: withoutId(page!.documents[i]!) });
              }}
            >
              <Icon name="copy" />
            </button>
            <button
              className="danger"
              aria-label={`${t('common.delete')} ${offset + i + 1}`}
              title={t('common.delete')}
              onClick={() => window.confirm(t(trashed ? 'mongo.trash.confirmDelete' : 'data.confirmDelete')) && write.mutate({ method: 'DELETE', body: { key: page!.keys[i] } })}
            >
              <Icon name="trash" />
            </button>
          </>
        )
    : undefined;

  return (
    <>
      <div className="data flush">
      <div className="actions view-bar data-toolbar">
        {editable && <button aria-label={t('data.addDocument')} title={t('data.addDocument')} onClick={() => openEditor(null)}><Icon name="plus" /></button>}
        <button aria-label={t('common.refresh')} title={t('common.refresh')} onClick={() => { cursors.current.clear(); void client.invalidateQueries({ queryKey: scope }); }}><Icon name="refresh" /></button>
        <button className="toggle-button" aria-expanded={filtering} onClick={() => setFiltering(!filtering)}>
          {t('mongo.filter')}
        </button>
        {applied && <code className="applied-filter" title={applied}>{applied.replace(/\s+/g, ' ')}</code>}
        {view === 'table' && (
          <>
            <button className="toggle-button" aria-pressed={prefs.flat} onClick={() => setPrefs({ ...prefs, flat: !prefs.flat })}>
              <Icon name="flatten" /> {t('mongo.flat')}
            </button>
            <details className="column-menu" ref={columnMenu}>
              <summary>
                <Icon name="columns" /> {t('mongo.columns')}
                {shown < columns.length && <span className="badge">{shown}/{columns.length}</span>}
                <Icon name="chevronDown" />
              </summary>
              <div className="column-panel">
                <ul>
                  {columns.map((c, i) => (
                    <li key={c}>
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={!prefs.hidden.includes(c)}
                          onChange={(e) => setPrefs({ ...prefs, hidden: e.target.checked ? prefs.hidden.filter((h) => h !== c) : [...prefs.hidden, c] })}
                        />
                        <span title={c}>{c}</span>
                      </label>
                      <button aria-label={`${t('mongo.moveUp')} ${c}`} title={t('mongo.moveUp')} disabled={i === 0} onClick={() => setPrefs({ ...prefs, order: moved(columns, c, i - 1) })}>↑</button>
                      <button aria-label={`${t('mongo.moveDown')} ${c}`} title={t('mongo.moveDown')} disabled={i === columns.length - 1} onClick={() => setPrefs({ ...prefs, order: moved(columns, c, i + 1) })}>↓</button>
                    </li>
                  ))}
                </ul>
                <button onClick={() => setPrefs({ ...NO_PREFS, flat: prefs.flat })}>{t('mongo.resetColumns')}</button>
              </div>
            </details>
          </>
        )}
        <button disabled={!schemaTools} title={schemaTools ? undefined : t('license.required')} onClick={() => setExplaining(true)}>
          {!schemaTools && <Icon name="lock" />}
          {t('mongo.explain')}
        </button>
        <span className="spacer" />
        <ViewSwitch value={view} onChange={setView} />
        <button
          aria-label={t('mongo.moreActions')}
          title={t('mongo.moreActions')}
          aria-haspopup="menu"
          aria-expanded={!!more}
          // Menu ouvert : sans cela, il se fermerait à l'appui puis rouvrirait au clic.
          onPointerDown={(e) => more && e.stopPropagation()}
          onClick={(e) => {
            const { right, bottom } = e.currentTarget.getBoundingClientRect();
            setMore(more ? null : { x: right - 220, y: bottom + 4 });
          }}
        >
          <Icon name="more" />
        </button>
      </div>

      <Split name="documents" className="data-split" open={filtering} top={
      <FilterBar
        key={filterKey}
        fields={fields.data ?? []}
        applied={applied}
        onApply={(filter) => {
          setApplied(filter);
          restart();
          // Même filtre réappliqué : relire.
          if (filter === applied) void client.invalidateQueries({ queryKey: scope });
          if (filter) saved.save.mutate({ filter });
        }}
      >
        <SavedFilters saved={saved} applied={applied} onLoad={load} />
      </FilterBar>
      }>
      {chosen.length > 0 && (
        <div className="actions selection">
          <span>{t('mongo.selected', { count: chosen.length })}</span>
          <button onClick={() => { write.reset(); setFielding({}); }}>{t('mongo.editSelection')}</button>
          <button onClick={() => setBulk({ remove: false, selection: { keys: chosen } })}>{t('mongo.bulkEdit')}</button>
          <button
            className="danger"
            onClick={() => window.confirm(t(trashed ? 'mongo.trash.confirmDeleteSelected' : 'mongo.confirmDeleteSelected', { count: chosen.length })) && write.mutate({ method: 'POST', path: 'mongo/delete', body: { keys: chosen } })}
          >
            {t('mongo.deleteSelection')}
          </button>
          <button onClick={() => setSelected(new Set())}>{t('mongo.clearSelection')}</button>
        </div>
      )}
      <ErrorMessage error={query.error ?? exporting.error ?? (editing || fielding ? null : write.error)} />
      {query.isPending && <p>{t('common.loading')}</p>}
      {editable && page?.keys.some((k) => !k) && <p className="muted">{t('mongo.notEditable')}</p>}

      <div className="data-view">
        {page && view === 'table' && (
          <TableView
            rows={rows}
            columns={columns}
            prefs={prefs}
            onPrefs={setPrefs}
            sort={sort}
            onSort={toggleSort}
            actions={actions && ((i) => <>{select?.(i)}{actions(i)}</>)}
            onEdit={edit}
            onField={openMenu}
          />
        )}
        {page && view === 'tree' && <TreeView key={`${offset} ${applied}`} docs={docs} actions={actions} select={select} onField={openMenu} />}
        {page && view === 'json' && <JsonView texts={page.documents} actions={actions} select={select} />}
        <div className="actions pager">
          <span>{count.data ? t('data.total', { count: count.data.count }) : count.error ? t('mongo.unknownTotal') : t('common.loading')}</span>
          <span className="spacer" />
          <label className="check">
            {t('data.pageSize')}
            <select value={limit} onChange={(e) => { setLimit(Number(e.target.value)); restart(); }}>
              {MONGO_PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <button aria-label={t('data.previous')} title={t('data.previous')} disabled={offset === 0} onClick={() => go(Math.max(0, offset - limit))}><Icon name="chevronLeft" /></button>
          <span>{docs.length ? `${offset + 1}–${offset + docs.length}` : '0'}</span>
          <button aria-label={t('data.next')} title={t('data.next')} disabled={!page?.hasMore || query.isPlaceholderData} onClick={() => go(offset + limit)}><Icon name="chevronRight" /></button>
        </div>
      </div>
      </Split>
      </div>

      {menu && <ContextMenu x={menu.x} y={menu.y} title={menu.path} items={menuItems(menu)} onClose={() => setMenu(null)} />}
      {more && <ContextMenu x={more.x} y={more.y} title={t('mongo.moreActions')} items={moreItems} onClose={() => setMore(null)} />}
      {fielding && (
        <FieldDialog
          path={fielding.path}
          initial={fielding.initial}
          count={chosen.length}
          error={write.error}
          busy={write.isPending}
          onClose={() => setFielding(null)}
          onSave={save}
        />
      )}

      {importing && <ImportDocuments url={`${url}/mongo`} object={object} onClose={() => setImporting(false)} onDone={reload} />}
      {bulk && (
        <BulkDialog url={`${url}/mongo`} object={object} name={target.name} {...bulk} trashed={trashed} fields={fields.data ?? []} onClose={() => setBulk(null)} onDone={reload} />
      )}
      {explaining && (
        <ExplainDialog
          target={target}
          filter={applied}
          sort={sort}
          canCreate={editable}
          onClose={() => setExplaining(false)}
          onCreated={() => void client.invalidateQueries({ queryKey: ['tree', target.connectionId] })}
        />
      )}
      {editing && page && (
        <DocumentEditor
          title={t(editing.index === null ? 'data.addDocument' : 'data.editDocument')}
          initial={editing.index === null ? (editing.copy ?? '{\n  \n}') : page.documents[editing.index]!}
          form={{ schema }}
          error={write.error}
          busy={write.isPending}
          onClose={() => setEditing(null)}
          onSave={(document) => {
            if (editing.index === null) return write.mutate({ method: 'POST', body: { document } });
            const original = page.documents[editing.index]!;
            const changeId = changesId(document, original);
            if (changeId && !window.confirm(t('mongo.confirmChangeId'))) return;
            write.mutate({ method: 'PATCH', body: { key: page.keys[editing.index], original, document, changeId } });
          }}
        />
      )}
    </>
  );
}
