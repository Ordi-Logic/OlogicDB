import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fromFilter, MONGO_OPS, toFilter, unsafeInteger, VALUELESS_OPS, type FilterRow, type MongoField } from '@ologicdb/shared/model';
import type { Json } from './format';

export interface Stage {
  id: number;
  op: string;
  value: unknown;
  enabled: boolean;
}

const KNOWN = ['$match', '$group', '$lookup', '$unwind', '$project', '$sort', '$limit', '$skip', '$geoNear'];
const ACCUMULATORS = ['$sum', '$avg', '$min', '$max', '$first', '$last', '$push', '$addToSet', '$count'];
const DEFAULTS: Record<string, unknown> = {
  $match: {}, $group: { _id: null, n: { $sum: 1 } }, $lookup: { from: '', localField: '', foreignField: '_id', as: '' }, $unwind: '$', $project: {}, $sort: {},
  $limit: 20, $skip: 0, $geoNear: { near: { type: 'Point', coordinates: [0, 0] }, distanceField: 'distance', spherical: true },
};

let ids = 0;
export const newStage = (op: string, value: unknown = DEFAULTS[op] ?? {}, enabled = true): Stage => ({ id: ++ids, op, value: structuredClone(value), enabled });

const isObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

/** null : le texte n'est pas un pipeline lisible sans perte. */
export function toStages(text: string): Stage[] | null {
  if (unsafeInteger(text)) return null;
  try {
    const list = JSON.parse(text) as unknown;
    if (!Array.isArray(list) || list.some((s) => !isObject(s) || Object.keys(s).length !== 1)) return null;
    return (list as Json[]).map((s) => {
      const [op, value] = Object.entries(s)[0]!;
      return newStage(op, value);
    });
  } catch {
    return null;
  }
}

export const toPipeline = (stages: Stage[]) => JSON.stringify(stages.filter((s) => s.enabled).map((s) => ({ [s.op]: s.value })), null, 2);

/** Valeur quelconque saisie en JSON ; un texte illisible bloque l'exécution. */
function JsonValue({ label, value, onChange }: { label: string; value: unknown; onChange: (v: unknown) => void }) {
  const [text, setText] = useState(() => JSON.stringify(value, null, 2));
  const read = (s: string) => {
    if (unsafeInteger(s)) return undefined;
    try {
      return JSON.parse(s) as unknown;
    } catch {
      return undefined;
    }
  };
  return (
    <textarea
      className="document"
      aria-label={label}
      spellCheck={false}
      rows={Math.min(Math.max(text.split('\n').length, 2), 14)}
      value={text}
      ref={(el) => el?.setCustomValidity(read(text) === undefined ? 'JSON' : '')}
      onChange={(e) => {
        setText(e.target.value);
        const next = read(e.target.value);
        if (next !== undefined) onChange(next);
      }}
    />
  );
}

interface FormProps {
  value: unknown;
  fields: MongoField[];
  onChange: (v: unknown) => void;
}

function Text({ label, value, onChange, list }: { label: string; value: string; onChange: (v: string) => void; list?: string }) {
  return (
    <label className="field">
      <span>{label}</span>
      <input list={list} value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

function MatchForm({ value, fields, onChange }: FormProps) {
  const { t } = useTranslation();
  const [filter, setFilter] = useState(() => fromFilter(JSON.stringify(value) === '{}' ? '' : JSON.stringify(value))!);
  const update = (rows: FilterRow[], combinator = filter.combinator) => {
    setFilter({ rows, combinator });
    onChange(toFilter({ rows, combinator }, fields));
  };
  const setRow = (i: number, patch: Partial<FilterRow>) => update(filter.rows.map((r, j) => (j === i ? { ...r, ...patch, json: undefined } : r)));
  return (
    <>
      {filter.rows.map((row, i) => (
        <div className="actions" key={i}>
          <input list="stage-fields" aria-label={t('mongo.field')} placeholder={t('mongo.field')} value={row.field} onChange={(e) => setRow(i, { field: e.target.value })} />
          <select aria-label={t('data.operator')} value={row.op} onChange={(e) => setRow(i, { op: e.target.value as FilterRow['op'] })}>
            {MONGO_OPS.map((op) => <option key={op} value={op}>{t(`mongo.ops.${op}`)}</option>)}
          </select>
          {!VALUELESS_OPS.includes(row.op) && <input aria-label={t('data.value')} value={row.value} onChange={(e) => setRow(i, { value: e.target.value })} />}
          <button type="button" aria-label={t('data.removeFilter')} onClick={() => update(filter.rows.filter((_, j) => j !== i))}>×</button>
        </div>
      ))}
      <div className="actions">
        <button type="button" onClick={() => setFilter({ ...filter, rows: [...filter.rows, { field: '', op: 'eq', value: '' }] })}>{t('data.addFilter')}</button>
        {filter.rows.length > 1 && (
          <select aria-label={t('mongo.combine')} value={filter.combinator} onChange={(e) => update(filter.rows, e.target.value as 'and' | 'or')}>
            <option value="and">{t('mongo.and')}</option>
            <option value="or">{t('mongo.or')}</option>
          </select>
        )}
      </div>
    </>
  );
}

/** Lignes clé / choix, pour le tri et la projection : l'ordre des lignes est celui des clés. */
function Pairs({ value, choices, onChange }: { value: Json; choices: [unknown, string][]; onChange: (v: unknown) => void }) {
  const { t } = useTranslation();
  const [rows, setRows] = useState<[string, unknown][]>(() => Object.entries(value));
  const update = (next: [string, unknown][]) => {
    setRows(next);
    onChange(Object.fromEntries(next.filter(([k]) => k)));
  };
  return (
    <>
      {rows.map(([key, choice], i) => (
        <div className="actions" key={i}>
          <input list="stage-fields" aria-label={t('mongo.field')} placeholder={t('mongo.field')} value={key} onChange={(e) => update(rows.map((r, j) => (j === i ? [e.target.value, r[1]] : r)))} />
          <select aria-label={`${t('mongo.choice')} ${key}`} value={JSON.stringify(choice)} onChange={(e) => update(rows.map((r, j) => (j === i ? [r[0], JSON.parse(e.target.value)] : r)))}>
            {choices.map(([v, label]) => <option key={label} value={JSON.stringify(v)}>{label}</option>)}
          </select>
          <button type="button" aria-label={t('common.delete')} onClick={() => update(rows.filter((_, j) => j !== i))}>×</button>
        </div>
      ))}
      <div><button type="button" onClick={() => setRows([...rows, ['', choices[0]![0]]])}>{t('mongo.addRow')}</button></div>
    </>
  );
}

type Accumulation = { name: string; op: string; of: string };
const operand = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));
const readOperand = (s: string): unknown => {
  if (s.startsWith('$') || !s) return s;
  try {
    return JSON.parse(s) as unknown;
  } catch {
    return s;
  }
};

/** `_id` simple (champ ou constante) et des accumulateurs à un seul argument. */
const simpleGroup = (v: unknown): v is Json =>
  isObject(v) && '_id' in v && (v._id === null || typeof v._id === 'string') &&
  Object.entries(v).every(([k, a]) => k === '_id' || (isObject(a) && Object.keys(a).length === 1 && ACCUMULATORS.includes(Object.keys(a)[0]!) && (Object.keys(a)[0] === '$count' || !isObject(Object.values(a)[0]))));

function GroupForm({ value, onChange }: FormProps) {
  const { t } = useTranslation();
  const [id, setId] = useState(() => ((value as Json)._id as string | null) ?? '');
  const [rows, setRows] = useState<Accumulation[]>(() =>
    Object.entries(value as Json).filter(([k]) => k !== '_id').map(([name, a]) => {
      const [op, of] = Object.entries(a as Json)[0]!;
      return { name, op, of: op === '$count' ? '' : operand(of) };
    }));
  const update = (group: string, next: Accumulation[]) => {
    setId(group);
    setRows(next);
    onChange(Object.fromEntries([['_id', group || null], ...next.filter((r) => r.name).map((r) => [r.name, { [r.op]: r.op === '$count' ? {} : readOperand(r.of) }])]));
  };
  const set = (i: number, patch: Partial<Accumulation>) => update(id, rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <>
      <Text label={t('mongo.groupBy')} value={id} list="stage-refs" onChange={(v) => update(v, rows)} />
      {rows.map((r, i) => (
        <div className="actions" key={i}>
          <input aria-label={t('mongo.outputField')} placeholder={t('mongo.outputField')} value={r.name} onChange={(e) => set(i, { name: e.target.value })} />
          <select aria-label={t('builder.aggregate')} value={r.op} onChange={(e) => set(i, { op: e.target.value })}>
            {ACCUMULATORS.map((a) => <option key={a} value={a}>{a}</option>)}
          </select>
          {r.op !== '$count' && <input list="stage-refs" aria-label={t('data.value')} value={r.of} onChange={(e) => set(i, { of: e.target.value })} />}
          <button type="button" aria-label={t('common.delete')} onClick={() => update(id, rows.filter((_, j) => j !== i))}>×</button>
        </div>
      ))}
      <div><button type="button" onClick={() => setRows([...rows, { name: '', op: '$sum', of: '1' }])}>{t('mongo.addRow')}</button></div>
    </>
  );
}

const only = (v: unknown, keys: string[]): v is Json => isObject(v) && Object.keys(v).every((k) => keys.includes(k));
const LOOKUP = ['from', 'localField', 'foreignField', 'as'];

/** Le formulaire de l'étape, si sa valeur tient dedans sans perte ; sinon null. */
function formFor(op: string, value: unknown): ((props: FormProps & { collections: string[] }) => React.ReactNode) | null {
  switch (op) {
    case '$match':
      return isObject(value) && fromFilter(JSON.stringify(value) === '{}' ? '' : JSON.stringify(value)) ? MatchForm : null;
    case '$group':
      return simpleGroup(value) ? GroupForm : null;
    case '$sort':
      return isObject(value) && Object.values(value).every((v) => v === 1 || v === -1)
        ? (p) => <Pairs value={p.value as Json} choices={[[1, '↑ 1'], [-1, '↓ -1']]} onChange={p.onChange} />
        : null;
    case '$project':
      return isObject(value) && Object.values(value).every((v) => v === 1 || v === 0)
        ? (p) => <Pairs value={p.value as Json} choices={[[1, 'include'], [0, 'exclude']]} onChange={p.onChange} />
        : null;
    case '$limit':
    case '$skip':
      return typeof value === 'number'
        ? (p) => <input type="number" min={op === '$limit' ? 1 : 0} step={1} required aria-label={op} value={p.value as number} onChange={(e) => p.onChange(Number(e.target.value))} />
        : null;
    case '$lookup':
      return only(value, LOOKUP) && LOOKUP.every((k) => typeof (value as Json)[k] === 'string')
        ? function Lookup(p) {
            const { t } = useTranslation();
            const v = p.value as Record<string, string>;
            const set = (k: string) => (next: string) => p.onChange({ ...v, [k]: next });
            return (
              <div className="stage-grid">
                <datalist id="stage-collections">{p.collections.map((c) => <option key={c} value={c} />)}</datalist>
                <Text label={t('mongo.lookup.from')} value={v.from!} list="stage-collections" onChange={set('from')} />
                <Text label={t('mongo.lookup.localField')} value={v.localField!} list="stage-fields" onChange={set('localField')} />
                <Text label={t('mongo.lookup.foreignField')} value={v.foreignField!} onChange={set('foreignField')} />
                <Text label={t('mongo.lookup.as')} value={v.as!} onChange={set('as')} />
              </div>
            );
          }
        : null;
    case '$unwind':
      return typeof value === 'string' || (only(value, ['path', 'preserveNullAndEmptyArrays']) && typeof (value as Json).path === 'string')
        ? function Unwind(p) {
            const { t } = useTranslation();
            const path = typeof p.value === 'string' ? p.value : ((p.value as Json).path as string);
            const keep = typeof p.value !== 'string' && !!(p.value as Json).preserveNullAndEmptyArrays;
            const next = (path: string, keep: boolean) => p.onChange(keep ? { path, preserveNullAndEmptyArrays: true } : path);
            return (
              <>
                <Text label={t('mongo.field')} value={path} list="stage-refs" onChange={(v) => next(v, keep)} />
                <label className="check"><input type="checkbox" checked={keep} onChange={(e) => next(path, e.target.checked)} /> {t('mongo.keepEmpty')}</label>
              </>
            );
          }
        : null;
    case '$geoNear': {
      const near = isObject(value) && isObject(value.near) ? value.near : null;
      return only(value, ['near', 'distanceField', 'maxDistance', 'spherical']) && near?.type === 'Point' && Array.isArray(near.coordinates) && near.coordinates.every((c) => typeof c === 'number')
        ? function GeoNear(p) {
            const { t } = useTranslation();
            const v = p.value as { near: { type: string; coordinates: number[] }; distanceField: string; maxDistance?: number; spherical?: boolean };
            const [lng = 0, lat = 0] = v.near.coordinates;
            const at = (coordinates: number[]) => p.onChange({ ...v, near: { type: 'Point', coordinates } });
            return (
              <div className="stage-grid">
                <label className="field"><span>{t('mongo.geo.lng')}</span><input type="number" step="any" required value={lng} onChange={(e) => at([Number(e.target.value), lat])} /></label>
                <label className="field"><span>{t('mongo.geo.lat')}</span><input type="number" step="any" required value={lat} onChange={(e) => at([lng, Number(e.target.value)])} /></label>
                <label className="field">
                  <span>{t('mongo.geo.maxDistance')}</span>
                  <input type="number" min={0} step="any" value={v.maxDistance ?? ''} onChange={(e) => {
                    const { maxDistance: _, ...rest } = v;
                    p.onChange(e.target.value === '' ? rest : { ...rest, maxDistance: Number(e.target.value) });
                  }} />
                </label>
                <Text label={t('mongo.geo.distanceField')} value={v.distanceField ?? ''} onChange={(distanceField) => p.onChange({ ...v, distanceField })} />
              </div>
            );
          }
        : null;
    }
    default:
      return null;
  }
}

function StageBody({ stage, fields, collections, onChange }: { stage: Stage; fields: MongoField[]; collections: string[]; onChange: (v: unknown) => void }) {
  const { t } = useTranslation();
  // Choisi à l'ouverture : la saisie ne doit pas changer de forme sous les doigts.
  const [Form] = useState(() => formFor(stage.op, stage.value));
  return Form
    ? <Form value={stage.value} fields={fields} collections={collections} onChange={onChange} />
    : <JsonValue label={`${t('mongo.stageValue')} ${stage.op}`} value={stage.value} onChange={onChange} />;
}

export function PipelineBuilder({ stages, fields, collections, onChange, onPreview }: {
  stages: Stage[]; fields: MongoField[]; collections: string[]; onChange: (stages: Stage[]) => void; onPreview: (index: number) => void;
}) {
  const { t } = useTranslation();
  const [adding, setAdding] = useState('$match');
  const [custom, setCustom] = useState('$addFields');
  const patch = (i: number, p: Partial<Stage>) => onChange(stages.map((s, j) => (j === i ? { ...s, ...p } : s)));
  const move = (i: number, to: number) => {
    const next = [...stages];
    next.splice(to, 0, ...next.splice(i, 1));
    onChange(next);
  };
  return (
    <div className="builder-stages">
      <datalist id="stage-fields">{fields.map((f) => <option key={f.path} value={f.path} />)}</datalist>
      <datalist id="stage-refs">{fields.map((f) => <option key={f.path} value={`$${f.path}`} />)}</datalist>
      {stages.map((s, i) => (
        <fieldset key={s.id} className={s.enabled ? 'stage' : 'stage disabled'}>
          <legend>{i + 1}. {s.op}</legend>
          <div className="actions">
            <label className="check"><input type="checkbox" aria-label={`${t('mongo.enableStage')} ${i + 1}`} checked={s.enabled} onChange={(e) => patch(i, { enabled: e.target.checked })} /> {t('mongo.enableStage')}</label>
            <span className="spacer" />
            <button type="button" onClick={() => onPreview(i)}>{`${t('mongo.previewStage')} ${i + 1}`}</button>
            <button type="button" aria-label={`${t('mongo.moveUp')} ${i + 1}`} disabled={i === 0} onClick={() => move(i, i - 1)}>↑</button>
            <button type="button" aria-label={`${t('mongo.moveDown')} ${i + 1}`} disabled={i === stages.length - 1} onClick={() => move(i, i + 1)}>↓</button>
            <button type="button" aria-label={`${t('common.delete')} ${i + 1}`} onClick={() => onChange(stages.filter((_, j) => j !== i))}>×</button>
          </div>
          <StageBody stage={s} fields={fields} collections={collections} onChange={(value) => patch(i, { value })} />
        </fieldset>
      ))}
      <div className="actions">
        <select aria-label={t('mongo.stage')} value={adding} onChange={(e) => setAdding(e.target.value)}>
          {KNOWN.map((op) => <option key={op} value={op}>{op}</option>)}
          <option value="">{t('mongo.otherStage')}</option>
        </select>
        {adding === '' && <input aria-label={t('mongo.stageName')} value={custom} onChange={(e) => setCustom(e.target.value)} />}
        <button type="button" onClick={() => onChange([...stages, newStage(adding || custom)])}>{t('mongo.addStage')}</button>
      </div>
    </div>
  );
}
