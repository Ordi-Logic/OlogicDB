import { useVirtualizer } from '@tanstack/react-virtual';
import { useReducer, useRef, type DragEvent, type PointerEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { MongoSort } from '@ologicdb/shared/model';
import { describeValue, isDocument, Value, type Json } from './format';

const ROW_HEIGHT = 29;
const WIDTH = 180;

export interface ColumnPrefs {
  order: string[];
  hidden: string[];
  widths: Record<string, number>;
  flat: boolean;
}
export const NO_PREFS: ColumnPrefs = { order: [], hidden: [], widths: {}, flat: false };

/** Sous-documents en colonnes `a.b` ; les valeurs typées restent entières. */
export function flatten(doc: Json, prefix = ''): Json {
  return Object.fromEntries(
    Object.entries(doc).flatMap(([key, value]) =>
      isDocument(value) && Object.keys(value).length ? Object.entries(flatten(value, `${prefix}${key}.`)) : [[`${prefix}${key}`, value]],
    ),
  );
}

/** Colonnes présentes dans la page, rangées selon les préférences ; les nouvelles à la fin. */
export function columnsOf(rows: Json[], prefs: ColumnPrefs): string[] {
  const found = new Set<string>();
  for (const row of rows) for (const key of Object.keys(row)) found.add(key);
  return [...prefs.order.filter((c) => found.has(c)), ...[...found].filter((c) => !prefs.order.includes(c))];
}

export function moved(columns: string[], column: string, to: number): string[] {
  const next = columns.filter((c) => c !== column);
  next.splice(to, 0, column);
  return next;
}

interface TableProps {
  rows: Json[];
  columns: string[];
  prefs: ColumnPrefs;
  onPrefs: (prefs: ColumnPrefs) => void;
  sort: MongoSort[];
  /** `add` : Maj+clic, pour trier sur plusieurs colonnes. */
  onSort: (field: string, add: boolean) => void;
  actions?: (index: number) => ReactNode;
  onEdit: (index: number) => void;
}

export function TableView({ rows, columns, prefs, onPrefs, sort, onSort, actions, onEdit }: TableProps) {
  const { t } = useTranslation();
  const visibleColumns = columns.filter((c) => !prefs.hidden.includes(c));
  const scroller = useRef<HTMLDivElement>(null);
  const virtual = useVirtualizer({ count: rows.length, getScrollElement: () => scroller.current, estimateSize: () => ROW_HEIGHT, overscan: 15 });
  const visible = virtual.getVirtualItems();
  const before = visible[0]?.start ?? 0;
  const after = visible.length ? virtual.getTotalSize() - visible[visible.length - 1]!.end : 0;
  const width = (c: string) => prefs.widths[c] ?? WIDTH;

  const drop = (target: string) => (e: DragEvent) => {
    const column = e.dataTransfer.getData('text/plain');
    if (columns.includes(column) && column !== target) onPrefs({ ...prefs, order: moved(columns, column, columns.indexOf(target)) });
  };
  const resize = (column: string) => (e: PointerEvent<HTMLSpanElement>) => {
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const start = e.clientX - width(column);
    const move = (event: globalThis.PointerEvent) =>
      onPrefs({ ...prefs, widths: { ...prefs.widths, [column]: Math.max(60, Math.round(event.clientX - start)) } });
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', () => handle.removeEventListener('pointermove', move), { once: true });
  };

  return (
    <div className="grid" ref={scroller}>
      <table>
        <colgroup>
          {actions && <col className="row-actions" />}
          {visibleColumns.map((c) => <col key={c} style={{ width: width(c) }} />)}
        </colgroup>
        <thead>
          <tr>
            {actions && <th />}
            {visibleColumns.map((c) => {
              const at = sort.findIndex((s) => s.field === c);
              const dir = sort[at]?.dir;
              return (
                <th
                  key={c}
                  className="resizable"
                  aria-sort={dir === 'asc' ? 'ascending' : dir === 'desc' ? 'descending' : undefined}
                  draggable
                  onDragStart={(e) => e.dataTransfer.setData('text/plain', c)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={drop(c)}
                >
                  <button title={t('mongo.sortHelp')} onClick={(e) => onSort(c, e.shiftKey)}>
                    {c} {dir === 'asc' ? '▲' : dir === 'desc' ? '▼' : ''}{dir && sort.length > 1 ? at + 1 : ''}
                  </button>
                  <span className="column-resizer" aria-hidden="true" onPointerDown={resize(c)} draggable={false} onDragStart={(e) => e.preventDefault()} />
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {before > 0 && <tr style={{ height: before }} />}
          {visible.map(({ index }) => (
            <tr key={index} style={{ height: ROW_HEIGHT }} onDoubleClick={() => onEdit(index)}>
              {actions && <td>{actions(index)}</td>}
              {visibleColumns.map((c) => {
                const value = rows[index]![c];
                return (
                  <td key={c} title={value === undefined ? '' : describeValue(value).text.slice(0, 500)}>
                    <Value value={value} />
                  </td>
                );
              })}
            </tr>
          ))}
          {after > 0 && <tr style={{ height: after }} />}
        </tbody>
      </table>
      {!rows.length && <p className="muted">{t('common.empty')}</p>}
    </div>
  );
}

/** Les branches ne sont construites qu'à l'ouverture. */
function Branch({ name, value }: { name: string; value: unknown }) {
  const nested = isDocument(value) || Array.isArray(value);
  if (!nested) {
    return (
      <li>
        <span className="key">{name}</span>: <Value value={value} />
      </li>
    );
  }
  return (
    <li>
      <Lazy summary={<><span className="key">{name}</span> <small className="muted">{Array.isArray(value) ? `[${value.length}]` : `{${Object.keys(value).length}}`}</small></>}>
        {() => <ul>{Object.entries(value).map(([k, v]) => <Branch key={k} name={k} value={v} />)}</ul>}
      </Lazy>
    </li>
  );
}

function Lazy({ summary, children, open }: { summary: ReactNode; children: () => ReactNode; open?: boolean }) {
  const content = useRef(false);
  const [, render] = useReducer((n: number) => n + 1, 0);
  content.current ||= !!open;
  return (
    <details
      open={open}
      onToggle={(e) => {
        if (e.currentTarget.open && !content.current) {
          content.current = true;
          render();
        }
      }}
    >
      <summary>{summary}</summary>
      {content.current && children()}
    </details>
  );
}

export function TreeView({ docs, actions }: { docs: Json[]; actions?: (index: number) => ReactNode }) {
  const { t } = useTranslation();
  return (
    <div className="documents">
      {docs.map((doc, i) => (
        <section key={i} className="document-card">
          {actions && <div className="card-actions">{actions(i)}</div>}
          <Lazy open={docs.length <= 20} summary={<><span className="key">_id</span>: <Value value={doc._id} /></>}>
            {() => <ul>{Object.entries(doc).map(([k, v]) => <Branch key={k} name={k} value={v} />)}</ul>}
          </Lazy>
        </section>
      ))}
      {!docs.length && <p className="muted">{t('common.empty')}</p>}
    </div>
  );
}

export function JsonView({ texts, actions }: { texts: string[]; actions?: (index: number) => ReactNode }) {
  const { t } = useTranslation();
  return (
    <div className="documents">
      {texts.map((text, i) => (
        <section key={i} className="document-card">
          {actions && <div className="card-actions">{actions(i)}</div>}
          <pre>{text}</pre>
        </section>
      ))}
      {!texts.length && <p className="muted">{t('common.empty')}</p>}
    </div>
  );
}
