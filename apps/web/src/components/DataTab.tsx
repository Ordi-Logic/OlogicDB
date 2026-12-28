import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EXPORT_MAX_ROWS, FILTER_OPS, PAGE_SIZES, type DataPage, type Filter, type Sort, type Values } from '@ologicdb/shared/model';
import { api, download } from '../api';
import { Icon } from './Icon';
import { CellValue, cellText } from './CellValue';
import { ImportDialog } from './ImportDialog';
import { DocumentEditor, RowEditor } from './RowEditor';
import type { ObjectTarget } from './Tree';
import { ErrorMessage } from './ui';

const ROW_HEIGHT = 29;
const NO_VALUE = ['isNull', 'notNull'];

type Editing = { index: number | null } | null;

export function DataTab({ target, canWrite }: { target: ObjectTarget; canWrite: boolean }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [draft, setDraft] = useState<Filter[]>([]);
  const [filters, setFilters] = useState<Filter[]>([]);
  const [sort, setSort] = useState<Sort[]>([]);
  const [limit, setLimit] = useState<number>(PAGE_SIZES[0]);
  const [offset, setOffset] = useState(0);
  const [editing, setEditing] = useState<Editing>(null);
  const [importing, setImporting] = useState(false);

  const url = `/connections/${target.connectionId}`;
  const object = { db: target.database, schema: target.schema, name: target.name };
  const scope = ['data', target.connectionId, target.database, target.schema, target.name];
  const query = useQuery({
    queryKey: [...scope, filters, sort, limit, offset],
    queryFn: () => api<DataPage>(`${url}/browse`, 'POST', { ...object, filters, sort, limit, offset }),
    placeholderData: keepPreviousData,
    staleTime: 0,
  });
  const page = query.data;
  const documents = !!page?.documents;

  const count = useMutation({ mutationFn: () => api<{ count: number }>(`${url}/count`, 'POST', { ...object, filters }) });
  const exporting = useMutation({
    mutationFn: (format: 'csv' | 'json') => download(`${url}/export`, { ...object, filters, sort, format }, `${target.name}.${format}`),
  });
  const write = useMutation({
    mutationFn: ({ method, body }: { method: string; body: object }) => api(`${url}/rows`, method, { ...object, ...body }),
    onSuccess: async () => {
      setEditing(null);
      count.reset();
      await client.invalidateQueries({ queryKey: scope });
    },
  });

  const rows = page?.rows ?? [];
  const scroller = useRef<HTMLDivElement>(null);
  const virtual = useVirtualizer({ count: rows.length, getScrollElement: () => scroller.current, estimateSize: () => ROW_HEIGHT, overscan: 15 });
  const visible = virtual.getVirtualItems();
  const before = visible[0]?.start ?? 0;
  const after = visible.length ? virtual.getTotalSize() - visible[visible.length - 1]!.end : 0;

  // Une vue n'est pas modifiable depuis la grille.
  const editable = canWrite && target.kind !== 'view';
  const rowEditable = (i: number) => editable && !!page?.rowKeys[i] && (!documents || !!page.documents![i]);

  const restart = () => {
    setOffset(0);
    count.reset();
    scroller.current?.scrollTo({ top: 0 });
  };
  const toggleSort = (column: string) => {
    const current = sort.find((s) => s.column === column)?.dir;
    setSort(current === 'desc' ? [] : [{ column, dir: current ? 'desc' : 'asc' }]);
    restart();
  };
  const setDraftAt = (i: number, patch: Partial<Filter>) => setDraft(draft.map((f, j) => (j === i ? { ...f, ...patch } : f)));
  const openEditor = (index: number | null) => {
    write.reset();
    setEditing({ index });
  };
  const remove = (key: Values) => window.confirm(t('data.confirmDelete')) && write.mutate({ method: 'DELETE', body: { key } });

  return (
    <div className="data">
      <form
        className="filters"
        onSubmit={(e) => {
          e.preventDefault();
          setFilters(draft);
          restart();
        }}
      >
        {draft.map((filter, i) => (
          <div className="actions" key={i}>
            <select aria-label={t('data.column')} value={filter.column} onChange={(e) => setDraftAt(i, { column: e.target.value })}>
              {page?.columns.map((c) => <option key={c.name}>{c.name}</option>)}
            </select>
            <select aria-label={t('data.operator')} value={filter.op} onChange={(e) => setDraftAt(i, { op: e.target.value as Filter['op'] })}>
              {FILTER_OPS.map((op) => <option key={op} value={op}>{t(`ops.${op}`)}</option>)}
            </select>
            {!NO_VALUE.includes(filter.op) && (
              <input aria-label={t('data.value')} value={filter.value ?? ''} onChange={(e) => setDraftAt(i, { value: e.target.value })} />
            )}
            <button type="button" aria-label={t('data.removeFilter')} onClick={() => setDraft(draft.filter((_, j) => j !== i))}>×</button>
          </div>
        ))}
        <div className="actions">
          <button type="button" disabled={!page?.columns.length} onClick={() => setDraft([...draft, { column: page!.columns[0]!.name, op: 'eq', value: '' }])}>
            {t('data.addFilter')}
          </button>
          {(draft.length > 0 || filters.length > 0) && <button className="primary">{t('data.apply')}</button>}
          {documents && draft.length > 0 && <small>{t('data.mongoFilterHelp')}</small>}
        </div>
      </form>

      <div className="actions toolbar">
        {editable && <button onClick={() => openEditor(null)}>{t(documents ? 'data.addDocument' : 'data.addRow')}</button>}
        {editable && <button onClick={() => setImporting(true)}>{t('admin.import')}</button>}
        <button onClick={() => void client.invalidateQueries({ queryKey: scope })}>{t('common.refresh')}</button>
        <button onClick={() => exporting.mutate('csv')} disabled={exporting.isPending}>{t('data.exportCsv')}</button>
        <button onClick={() => exporting.mutate('json')} disabled={exporting.isPending}>{t('data.exportJson')}</button>
        <span className="spacer" />
        {count.data ? <span>{t('data.total', { count: count.data.count })}</span> : <button onClick={() => count.mutate()}>{t('data.count')}</button>}
        <select aria-label={t('data.pageSize')} value={limit} onChange={(e) => { setLimit(Number(e.target.value)); restart(); }}>
          {PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
        <button aria-label={t('data.previous')} disabled={offset === 0} onClick={() => { setOffset(Math.max(0, offset - limit)); scroller.current?.scrollTo({ top: 0 }); }}>‹</button>
        <span>{rows.length ? `${offset + 1}–${offset + rows.length}` : '0'}</span>
        <button aria-label={t('data.next')} disabled={!page?.hasMore} onClick={() => { setOffset(offset + limit); scroller.current?.scrollTo({ top: 0 }); }}>›</button>
      </div>

      <ErrorMessage error={query.error ?? count.error ?? exporting.error ?? (editing ? null : write.error)} />
      {exporting.data?.truncated && <p className="error">{t('data.truncatedExport', { count: EXPORT_MAX_ROWS })}</p>}
      {editable && page && !documents && rows.length > 0 && page.rowKeys.every((k) => !k) && <p className="muted">{t('data.noKey')}</p>}
      {query.isPending && <p>{t('common.loading')}</p>}

      {page && (
        <div className="grid" ref={scroller}>
          <table>
            <colgroup>
              {editable && <col className="row-actions" />}
              {page.columns.map((c) => <col key={c.name} />)}
            </colgroup>
            <thead>
              <tr>
                {editable && <th />}
                {page.columns.map((c) => {
                  const dir = sort.find((s) => s.column === c.name)?.dir;
                  return (
                    <th key={c.name} aria-sort={dir === 'asc' ? 'ascending' : dir === 'desc' ? 'descending' : undefined}>
                      <button title={c.type} onClick={() => toggleSort(c.name)}>
                        {c.name} {dir === 'asc' ? '▲' : dir === 'desc' ? '▼' : ''}
                      </button>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {before > 0 && <tr style={{ height: before }} />}
              {visible.map(({ index }) => (
                <tr key={index} style={{ height: ROW_HEIGHT }} onDoubleClick={() => rowEditable(index) && openEditor(index)}>
                  {editable && (
                    <td>
                      {rowEditable(index) && (
                        <>
                          <button aria-label={`${t('common.edit')} ${offset + index + 1}`} title={t('common.edit')} onClick={() => openEditor(index)}><Icon name="edit" /></button>
                          <button className="danger" aria-label={`${t('common.delete')} ${offset + index + 1}`} title={t('common.delete')} onClick={() => remove(page.rowKeys[index]!)}><Icon name="trash" /></button>
                        </>
                      )}
                    </td>
                  )}
                  {rows[index]!.map((cell, j) => (
                    <td key={j} title={cellText(cell).slice(0, 500)}>
                      <CellValue cell={cell} />
                    </td>
                  ))}
                </tr>
              ))}
              {after > 0 && <tr style={{ height: after }} />}
            </tbody>
          </table>
          {!rows.length && <p className="muted">{t('common.empty')}</p>}
        </div>
      )}

      {importing && (
        <ImportDialog
          url={url}
          object={object}
          documents={documents}
          onClose={() => setImporting(false)}
          onDone={() => {
            count.reset();
            void client.invalidateQueries({ queryKey: scope });
          }}
        />
      )}
      {editing && page && !documents && (
        <RowEditor
          title={t(editing.index === null ? 'data.addRow' : 'data.editRow')}
          columns={page.columns}
          row={editing.index === null ? null : rows[editing.index]!}
          error={write.error}
          busy={write.isPending}
          onClose={() => setEditing(null)}
          onSave={(values) => {
            if (editing.index === null) write.mutate({ method: 'POST', body: { values } });
            else if (Object.keys(values).length) write.mutate({ method: 'PATCH', body: { key: page.rowKeys[editing.index], values } });
            else setEditing(null);
          }}
        />
      )}
      {editing && documents && (
        <DocumentEditor
          title={t(editing.index === null ? 'data.addDocument' : 'data.editDocument')}
          initial={editing.index === null ? '{\n  \n}' : page!.documents![editing.index]!}
          error={write.error}
          busy={write.isPending}
          onClose={() => setEditing(null)}
          onSave={(document) =>
            editing.index === null
              ? write.mutate({ method: 'POST', body: { document } })
              : write.mutate({
                  method: 'PATCH',
                  body: { key: page!.rowKeys[editing.index], original: page!.documents![editing.index], document },
                })
          }
        />
      )}
    </div>
  );
}
