import { lazy, Suspense, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { fromFilter, MONGO_OPS, toFilter, VALUELESS_OPS, type FilterRow, type MongoField, type VisualFilter } from '@ologicdb/shared/model';
import { Tabs } from '../ui';

const CodeEditor = lazy(() => import('../CodeEditor'));

const OPERATORS = ['$and', '$or', '$nor', '$not', '$eq', '$ne', '$gt', '$gte', '$lt', '$lte', '$in', '$nin', '$exists', '$type', '$regex', '$options',
  '$elemMatch', '$size', '$all', '$expr', '$mod', '$oid', '$date', '$numberLong', '$numberDecimal'];

const pretty = (filter: object) => (Object.keys(filter).length ? JSON.stringify(filter, null, 2) : '');

/** Section repliable : saisie du filtre en lignes ou en JSON ; `onApply` reçoit toujours du JSON. */
export function FilterBar({ fields, applied, onApply, open, onToggle, children }: {
  fields: MongoField[]; applied: string; onApply: (filter: string) => void; open: boolean; onToggle: () => void; children?: ReactNode;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [formId, bodyId] = [`${id}form`, `${id}body`];
  // Filtre reçu d'ailleurs (favori, schéma) : en lignes s'il y tient, sinon en JSON.
  const [initial] = useState(() => fromFilter(applied));
  const [mode, setMode] = useState<'visual' | 'json'>(initial ? 'visual' : 'json');
  const [visual, setVisual] = useState<VisualFilter>(initial ?? { combinator: 'and', rows: [] });
  const [text, setText] = useState(applied);
  const [complex, setComplex] = useState(false);
  const editor = useRef<{ text: () => string; setValue: (v: string) => void } | null>(null);

  const setRow = (i: number, patch: Partial<FilterRow>) =>
    // Une ligne retouchée est reconvertie selon le type du champ.
    setVisual({ ...visual, rows: visual.rows.map((r, j) => (j === i ? { ...r, ...patch, json: undefined } : r)) });

  const toJson = () => {
    setText(pretty(toFilter(visual, fields)));
    setComplex(false);
    setMode('json');
  };
  const toVisual = () => {
    const parsed = fromFilter(text);
    setComplex(!parsed);
    if (!parsed) return;
    setVisual(parsed);
    setMode('visual');
  };
  const apply = () => onApply(mode === 'json' ? text.trim() : pretty(toFilter(visual, fields)));
  const completions = [...OPERATORS, ...fields.map((f) => f.path)];

  return (
    <section className="filter-panel">
      <button type="button" className="filter-toggle" aria-expanded={open} aria-controls={bodyId} onClick={onToggle}>
        <span aria-hidden="true">{open ? '▾' : '▸'}</span>
        <strong>{t('mongo.filterTitle')}</strong>
        {applied && <code>{applied.replace(/\s+/g, ' ')}</code>}
      </button>
      <div id={bodyId} hidden={!open}>
        <Tabs items={[{ id: 'visual', label: t('mongo.visual') }, { id: 'json', label: 'JSON' }]} value={mode} onChange={(m) => (m === 'visual' ? toVisual() : toJson())} />
        <form
          id={formId}
          className="filters"
          onSubmit={(e) => {
            e.preventDefault();
            apply();
          }}
        >
          {mode === 'visual' ? (
            <>
              <datalist id="mongo-fields">{fields.map((f) => <option key={f.path} value={f.path}>{f.types.join(' | ')}</option>)}</datalist>
              {visual.rows.map((row, i) => (
                <div className="actions" key={i}>
                  <input list="mongo-fields" aria-label={t('mongo.field')} placeholder={t('mongo.field')} value={row.field} onChange={(e) => setRow(i, { field: e.target.value })} />
                  <select aria-label={t('data.operator')} value={row.op} onChange={(e) => setRow(i, { op: e.target.value as FilterRow['op'] })}>
                    {MONGO_OPS.map((op) => <option key={op} value={op}>{t(`mongo.ops.${op}`)}</option>)}
                  </select>
                  {!VALUELESS_OPS.includes(row.op) && (
                    <input aria-label={t('data.value')} placeholder={row.op === 'in' ? 'a, b, c' : ''} value={row.value} onChange={(e) => setRow(i, { value: e.target.value })} />
                  )}
                  <button type="button" aria-label={t('data.removeFilter')} onClick={() => setVisual({ ...visual, rows: visual.rows.filter((_, j) => j !== i) })}>×</button>
                </div>
              ))}
              <div className="actions">
                <button type="button" onClick={() => setVisual({ ...visual, rows: [...visual.rows, { field: fields[0]?.path ?? '_id', op: 'eq', value: '' }] })}>
                  {t('data.addFilter')}
                </button>
                {visual.rows.length > 1 && (
                  <select aria-label={t('mongo.combine')} value={visual.combinator} onChange={(e) => setVisual({ ...visual, combinator: e.target.value as 'and' | 'or' })}>
                    <option value="and">{t('mongo.and')}</option>
                    <option value="or">{t('mongo.or')}</option>
                  </select>
                )}
              </div>
            </>
          ) : (
            <div className="filter-editor">
              <Suspense fallback={<p>{t('common.loading')}</p>}>
                <CodeEditor
                  initial={text}
                  language="json"
                  tables={[]}
                  completions={completions}
                  label={t('mongo.jsonFilter')}
                  onChange={(v) => {
                    setText(v);
                    setComplex(false);
                  }}
                  onRun={() => onApply(editor.current?.text().trim() ?? '')}
                  handle={editor}
                />
              </Suspense>
            </div>
          )}
        </form>
        {children}
        <div className="actions filter-footer">
          {complex && <small className="error" role="alert">{t('mongo.tooComplex')}</small>}
          <span className="spacer" />
          {(mode === 'json' || visual.rows.length > 0 || applied) && <button className="primary" form={formId}>{t('data.apply')}</button>}
        </div>
      </div>
    </section>
  );
}
