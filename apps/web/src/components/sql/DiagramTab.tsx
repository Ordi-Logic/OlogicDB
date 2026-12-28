import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { SCHEMA_MAX_TABLES, type DatabaseSchema, type SchemaTable } from '@ologicdb/shared/model';
import { api, saveFile } from '../../api';
import { params, type DatabaseTarget, type ObjectTarget } from '../Tree';
import { ErrorMessage } from '../ui';
import { HEADER, layout, LINE, tableKey } from './diagramLayout';

interface View {
  x: number;
  y: number;
  k: number;
}
const START: View = { x: 0, y: 0, k: 1 };
const clamp = (k: number) => Math.min(Math.max(k, 0.1), 3);
const EXPORTED = ['fill', 'stroke', 'stroke-width', 'font-family', 'font-size', 'font-weight'];

/** Fichier autonome : les couleurs calculées sont recopiées, les feuilles de style n'y suivraient pas. */
function toSvg(source: SVGSVGElement, width: number, height: number): string {
  const copy = source.cloneNode(true) as SVGSVGElement;
  const originals = source.querySelectorAll('*');
  copy.querySelectorAll('*').forEach((element, i) => {
    const style = getComputedStyle(originals[i]!);
    element.setAttribute('style', EXPORTED.map((p) => `${p}:${style.getPropertyValue(p)}`).join(';'));
  });
  // Tout le diagramme, quels que soient le zoom et le déplacement à l'écran.
  copy.querySelector('.diagram-view')!.removeAttribute('transform');
  copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  copy.setAttribute('width', String(Math.ceil(width)));
  copy.setAttribute('height', String(Math.ceil(height)));
  copy.setAttribute('viewBox', `0 0 ${Math.ceil(width)} ${Math.ceil(height)}`);
  copy.setAttribute('style', `background:${getComputedStyle(source).backgroundColor}`);
  copy.removeAttribute('class');
  return new XMLSerializer().serializeToString(copy);
}

export function DiagramTab({ target, onOpen }: { target: DatabaseTarget; onOpen: (o: ObjectTarget) => void }) {
  const { t } = useTranslation();
  const svg = useRef<SVGSVGElement>(null);
  const [view, setView] = useState<View>(START);
  /** Vide : tous les schémas. */
  const [schema, setSchema] = useState('');
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const query = useQuery({
    queryKey: ['tree', target.connectionId, 'diagram', target.database],
    queryFn: () => api<DatabaseSchema>(`/connections/${target.connectionId}/diagram?${params({ db: target.database })}`),
  });
  const schemas = [...new Set((query.data?.tables ?? []).flatMap((x) => x.schema ?? []))];
  const diagram = useMemo(
    () => layout((query.data?.tables ?? []).filter((x) => !schema || x.schema === schema)),
    [query.data, schema],
  );

  /** Zoom autour d'un point de la zone de dessin (par défaut son centre). */
  const zoom = (factor: number, at?: { x: number; y: number }) =>
    setView((v) => {
      const box = svg.current!.getBoundingClientRect();
      const p = at ?? { x: box.width / 2, y: box.height / 2 };
      const k = clamp(v.k * factor);
      return { k, x: p.x - ((p.x - v.x) / v.k) * k, y: p.y - ((p.y - v.y) / v.k) * k };
    });
  const fit = () => {
    const box = svg.current!.getBoundingClientRect();
    const k = clamp(Math.min(box.width / diagram.width, box.height / diagram.height, 1));
    setView({ k, x: (box.width - diagram.width * k) / 2, y: 0 });
  };

  const drawn = !!diagram.boxes.length;
  useEffect(() => {
    const element = svg.current;
    if (!element) return;
    // `onWheel` de React est passif : il ne pourrait pas empêcher le défilement de la page.
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const box = element.getBoundingClientRect();
      zoom(e.deltaY < 0 ? 1.1 : 1 / 1.1, { x: e.clientX - box.left, y: e.clientY - box.top });
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [drawn]);

  const down = (e: PointerEvent) => {
    if (e.button === 0) drag.current = { x: e.clientX, y: e.clientY, moved: false };
  };
  const move = (e: PointerEvent<SVGSVGElement>) => {
    const from = drag.current;
    if (!from || !(e.buttons & 1)) return;
    const dx = e.clientX - from.x;
    const dy = e.clientY - from.y;
    if (!from.moved && Math.hypot(dx, dy) < 4) return;
    // Capturé seulement une fois déplacé : un simple clic doit atteindre la table.
    if (!from.moved) e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, moved: true };
    setView((v) => ({ ...v, x: v.x + dx, y: v.y + dy }));
  };

  const open = (table: SchemaTable) =>
    onOpen({ ...target, schema: table.schema, name: table.name, kind: 'table' });
  const foreign = (table: SchemaTable) => new Set(table.keys.filter((k) => k.kind === 'foreign').flatMap((k) => k.columns));

  return (
    <div className="diagram">
      <div className="actions">
        {schemas.length > 1 && (
          <label className="check">
            {t('admin.schema')}
            <select value={schema} onChange={(e) => { setSchema(e.target.value); setView(START); }}>
              <option value="">{t('server.allSchemas')}</option>
              {schemas.map((s) => <option key={s}>{s}</option>)}
            </select>
          </label>
        )}
        <button disabled={!drawn} onClick={() => zoom(1.2)} aria-label={t('diagram.zoomIn')} title={t('diagram.zoomIn')}>+</button>
        <button disabled={!drawn} onClick={() => zoom(1 / 1.2)} aria-label={t('diagram.zoomOut')} title={t('diagram.zoomOut')}>−</button>
        <button disabled={!drawn} onClick={fit}>{t('diagram.fit')}</button>
        <button disabled={!drawn} onClick={() => saveFile(new Blob([toSvg(svg.current!, diagram.width, diagram.height)], { type: 'image/svg+xml' }), `${target.database}.svg`)}>
          {t('diagram.export')}
        </button>
        <button onClick={() => void query.refetch()}>{t('common.refresh')}</button>
      </div>
      {query.isPending && <p>{t('common.loading')}</p>}
      <ErrorMessage error={query.error} />
      {query.data?.truncated && <p className="muted">{t('diagram.truncated', { count: SCHEMA_MAX_TABLES })}</p>}
      {query.data && !drawn && <p className="muted">{t('common.empty')}</p>}
      {drawn && (
        <svg ref={svg} className="diagram-canvas" role="group" aria-label={t('tools.diagram')} onPointerDown={down} onPointerMove={move}>
          <defs>
            <marker id="diagram-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">
              <path className="diagram-arrow" d="M0 0L10 5L0 10z" />
            </marker>
          </defs>
          <g className="diagram-view" transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
            {diagram.links.map((link) => (
              <polyline key={link.id} className="diagram-link" markerEnd="url(#diagram-arrow)" points={link.points.map((p) => `${p.x},${p.y}`).join(' ')}>
                <title>{link.label}</title>
              </polyline>
            ))}
            {diagram.boxes.map(({ table, x, y, width, height }) => {
              const references = foreign(table);
              const title = [table.schema, table.name].filter(Boolean).join('.');
              return (
                <g
                  key={tableKey(table.schema, table.name)}
                  className="diagram-table"
                  transform={`translate(${x} ${y})`}
                  role="button"
                  tabIndex={0}
                  aria-label={title}
                  onClick={() => !drag.current?.moved && open(table)}
                  onKeyDown={(e) => e.key === 'Enter' && open(table)}
                >
                  <rect className="diagram-box" width={width} height={height} rx="8" />
                  <text className="diagram-title" x="12" y="19">{title}</text>
                  <line className="diagram-rule" x1="0" x2={width} y1={HEADER} y2={HEADER} />
                  {table.columns.map((c, i) => (
                    <g key={c.name}>
                      <text className={c.primaryKey ? 'diagram-column diagram-primary' : references.has(c.name) ? 'diagram-column diagram-foreign' : 'diagram-column'} x="12" y={HEADER + 17 + i * LINE}>
                        {c.name}
                      </text>
                      <text className="diagram-type" x={width - 12} y={HEADER + 17 + i * LINE} textAnchor="end">{c.type.length > 24 ? `${c.type.slice(0, 23)}…` : c.type}</text>
                    </g>
                  ))}
                </g>
              );
            })}
          </g>
        </svg>
      )}
      {drawn && <p className="muted">{t('diagram.help')}</p>}
    </div>
  );
}
