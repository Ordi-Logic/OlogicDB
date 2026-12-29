import { useVirtualizer } from '@tanstack/react-virtual';
import { useReducer, useRef, useState, type DragEvent, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { MongoSort } from '@ologicdb/shared/model';
import { Tabs } from '../ui';
import { describeValue, isDocument, Value, type Json } from './format';

const ROW_HEIGHT = 29;
const WIDTH = 180;
const MIN_WIDTH = 60;

export const VIEWS = ['table', 'tree', 'json'] as const;
export type View = (typeof VIEWS)[number];
const VIEW_ICONS = { table: 'table', tree: 'hierarchy', json: 'braces' } as const;

export function ViewSwitch({ value, onChange }: { value: View; onChange: (view: View) => void }) {
  const { t } = useTranslation();
  return <Tabs items={VIEWS.map((v) => ({ id: v, label: t(`mongo.view.${v}`), icon: VIEW_ICONS[v] }))} value={value} onChange={onChange} />;
}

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

/** Clic droit sur le champ d'un document ; `path` est pointé (`a.b`). */
export type FieldMenu = (index: number, path: string, event: MouseEvent) => void;

/** Case de sélection d'un document ; null s'il ne peut pas être modifié. */
export type Selector = (index: number) => ReactNode;

interface TableProps {
  rows: Json[];
  columns: string[];
  prefs: ColumnPrefs;
  onPrefs: (prefs: ColumnPrefs) => void;
  sort: MongoSort[];
  /** `add` : Maj+clic, pour trier sur plusieurs colonnes. */
  onSort?: (field: string, add: boolean) => void;
  actions?: (index: number) => ReactNode;
  onEdit?: (index: number) => void;
  onField?: FieldMenu;
}

export function TableView({ rows, columns, prefs, onPrefs, sort, onSort, actions, onEdit, onField }: TableProps) {
  const { t } = useTranslation();
  const visibleColumns = columns.filter((c) => !prefs.hidden.includes(c));
  const scroller = useRef<HTMLDivElement>(null);
  const virtual = useVirtualizer({ count: rows.length, getScrollElement: () => scroller.current, estimateSize: () => ROW_HEIGHT, overscan: 15 });
  const visible = virtual.getVirtualItems();
  const before = visible[0]?.start ?? 0;
  const after = visible.length ? virtual.getTotalSize() - visible[visible.length - 1]!.end : 0;
  // Largeur suivie pendant le geste ; les préférences ne sont écrites qu'au relâchement.
  const [resizing, setResizing] = useState<{ column: string; width: number } | null>(null);
  const gesture = useRef<{ column: string; start: number; width: number } | null>(null);
  const width = (c: string) => (resizing?.column === c ? resizing.width : (prefs.widths[c] ?? WIDTH));

  const drop = (target: string) => (e: DragEvent) => {
    const column = e.dataTransfer.getData('text/plain');
    if (columns.includes(column) && column !== target) onPrefs({ ...prefs, order: moved(columns, column, columns.indexOf(target)) });
  };
  const startResize = (column: string) => (e: PointerEvent<HTMLSpanElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const current = width(column);
    gesture.current = { column, start: e.clientX - current, width: current };
    setResizing({ column, width: current });
  };
  const moveResize = (e: PointerEvent) => {
    const g = gesture.current;
    if (!g) return;
    g.width = Math.max(MIN_WIDTH, Math.round(e.clientX - g.start));
    setResizing({ column: g.column, width: g.width });
  };
  // Appelé aussi bien au relâchement qu'à l'annulation du geste.
  const endResize = () => {
    const g = gesture.current;
    if (!g) return;
    gesture.current = null;
    setResizing(null);
    onPrefs({ ...prefs, widths: { ...prefs.widths, [g.column]: g.width } });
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
                  // Sans cela, un geste rapide sur la poignée déplace la colonne au lieu de la redimensionner.
                  draggable={!resizing}
                  onDragStart={(e) => e.dataTransfer.setData('text/plain', c)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={drop(c)}
                >
                  <button title={onSort && t('mongo.sortHelp')} onClick={(e) => onSort?.(c, e.shiftKey)}>
                    {c} {dir === 'asc' ? '▲' : dir === 'desc' ? '▼' : ''}{dir && sort.length > 1 ? at + 1 : ''}
                  </button>
                  <span
                    className={resizing?.column === c ? 'column-resizer active' : 'column-resizer'}
                    aria-hidden="true"
                    onPointerDown={startResize(c)}
                    onPointerMove={moveResize}
                    onLostPointerCapture={endResize}
                  />
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {before > 0 && <tr style={{ height: before }} />}
          {visible.map(({ index }) => (
            <tr key={index} style={{ height: ROW_HEIGHT }} onDoubleClick={() => onEdit?.(index)}>
              {actions && <td>{actions(index)}</td>}
              {visibleColumns.map((c) => {
                const value = rows[index]![c];
                return (
                  <td key={c} title={value === undefined ? '' : describeValue(value).text.slice(0, 500)} onContextMenu={onField && ((e) => onField(index, c, e))}>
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
function Branch({ name, value, path, onField }: { name: string; value: unknown; path: string; onField?: (path: string, event: MouseEvent) => void }) {
  const nested = isDocument(value) || Array.isArray(value);
  const menu = onField && ((e: MouseEvent) => {
    e.stopPropagation();
    onField(path, e);
  });
  if (!nested) {
    return (
      <li onContextMenu={menu}>
        <span className="key">{name}</span>: <Value value={value} />
      </li>
    );
  }
  return (
    <li onContextMenu={menu}>
      <Lazy summary={<><span className="key">{name}</span> <small className="muted">{Array.isArray(value) ? `[${value.length}]` : `{${Object.keys(value).length}}`}</small></>}>
        {() => <ul>{Object.entries(value).map(([k, v]) => <Branch key={k} name={k} value={v} path={`${path}.${k}`} onField={onField} />)}</ul>}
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

interface CardProps {
  actions?: (index: number) => ReactNode;
  select?: Selector;
}

function Card({ index, actions, select, children }: CardProps & { index: number; children: ReactNode }) {
  return (
    <section className="document-card">
      {select && <div className="card-select">{select(index)}</div>}
      {actions && <div className="card-actions">{actions(index)}</div>}
      {children}
    </section>
  );
}

export function TreeView({ docs, actions, select, onField }: CardProps & { docs: Json[]; onField?: FieldMenu }) {
  const { t } = useTranslation();
  return (
    <div className={select ? 'documents selectable' : 'documents'}>
      {docs.map((doc, i) => (
        <Card key={i} index={i} actions={actions} select={select}>
          <Lazy open={docs.length <= 20} summary={<><span className="key">_id</span>: <Value value={doc._id} /></>}>
            {() => (
              <ul>
                {Object.entries(doc).map(([k, v]) => (
                  <Branch key={k} name={k} value={v} path={k} onField={onField && ((path, e) => onField(i, path, e))} />
                ))}
              </ul>
            )}
          </Lazy>
        </Card>
      ))}
      {!docs.length && <p className="muted">{t('common.empty')}</p>}
    </div>
  );
}

export function JsonView({ texts, actions, select }: CardProps & { texts: string[] }) {
  const { t } = useTranslation();
  return (
    <div className={select ? 'documents selectable' : 'documents'}>
      {texts.map((text, i) => (
        <Card key={i} index={i} actions={actions} select={select}>
          <pre>{text}</pre>
        </Card>
      ))}
      {!texts.length && <p className="muted">{t('common.empty')}</p>}
    </div>
  );
}

export const valueAt = (doc: Json, path: string): unknown =>
  path in doc ? doc[path] : path.split('.').reduce<unknown>((v, key) => (v !== null && typeof v === 'object' ? (v as Json)[key] : undefined), doc);
