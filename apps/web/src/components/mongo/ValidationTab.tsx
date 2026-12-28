import { useMutation, useQuery } from '@tanstack/react-query';
import { lazy, Suspense, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { VALIDATION_ACTIONS, VALIDATION_LEVELS, type AdminOp, type MongoFindResult, type MongoInfo, type MongoSchema } from '@ologicdb/shared/model';
import { api } from '../../api';
import { params, type ObjectTarget } from '../Tree';
import { ErrorMessage, Field } from '../ui';

const CodeEditor = lazy(() => import('../CodeEditor'));

const BSON_TYPES = ['', 'string', 'int', 'long', 'double', 'decimal', 'number', 'bool', 'date', 'objectId', 'object', 'array', 'null', 'binData'];
const KEYWORDS = ['$jsonSchema', 'bsonType', 'required', 'properties', 'enum', 'minimum', 'maximum', 'minLength', 'maxLength', 'pattern', 'items', 'description', 'additionalProperties'];

interface Rule {
  name: string;
  type: string;
  required: boolean;
  description: string;
  /** Contraintes que les lignes ne montrent pas, conservées telles quelles. */
  rest: Record<string, unknown>;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Lignes du formulaire ; null si le validateur ne s'y réduit pas sans perte. */
function toRules(text: string): Rule[] | null {
  try {
    const validator = JSON.parse(text || '{}') as unknown;
    if (!isObject(validator)) return null;
    if (!Object.keys(validator).length) return [];
    const schema = validator.$jsonSchema;
    if (Object.keys(validator).length !== 1 || !isObject(schema) || Object.keys(schema).some((k) => !['bsonType', 'required', 'properties'].includes(k))) return null;
    if (schema.bsonType !== undefined && schema.bsonType !== 'object') return null;
    const required = (schema.required ?? []) as string[];
    const properties = (schema.properties ?? {}) as Record<string, unknown>;
    const names = [...new Set([...Object.keys(properties), ...required])];
    if (Object.values(properties).some((p) => !isObject(p) || (p.bsonType !== undefined && typeof p.bsonType !== 'string'))) return null;
    return names.map((name) => {
      const { bsonType, description, ...rest } = (properties[name] ?? {}) as Record<string, unknown>;
      return { name, type: (bsonType as string) ?? '', description: (description as string) ?? '', required: required.includes(name), rest };
    });
  } catch {
    return null;
  }
}

function toText(rules: Rule[]): string {
  const named = rules.filter((r) => r.name);
  if (!named.length) return '{}';
  const required = named.filter((r) => r.required).map((r) => r.name);
  const properties = Object.fromEntries(named.map((r) => [r.name, { ...(r.type ? { bsonType: r.type } : {}), ...(r.description ? { description: r.description } : {}), ...r.rest }]));
  return JSON.stringify({ $jsonSchema: { bsonType: 'object', ...(required.length ? { required } : {}), properties } }, null, 2);
}

/** Schéma proposé à partir d'un échantillon : les champs de premier niveau, obligatoires s'ils sont partout. */
function propose(schema: MongoSchema): Rule[] {
  return schema.fields
    .filter((f) => !f.path.includes('.'))
    .map((f) => {
      const types = f.types.map(([type]) => type);
      return { name: f.path, type: types.length === 1 ? types[0]! : '', required: f.present === schema.sampled, description: '', rest: types.length > 1 ? { bsonType: types } : {} };
    });
}

export function ValidationTab({ target, canWrite, onChanged }: { target: ObjectTarget; canWrite: boolean; onChanged: (op: AdminOp) => void }) {
  const { t } = useTranslation();
  const url = `/connections/${target.connectionId}`;
  const object = { db: target.database, name: target.name };
  const info = useQuery({
    queryKey: ['tree', target.connectionId, 'describe', target.database, undefined, target.name, 'info'],
    queryFn: () => api<MongoInfo>(`${url}/mongo/info?${params(object)}`),
  });
  // Gardé ici : l'éditeur est recréé quand la règle relue a changé.
  const [saved, setSaved] = useState(false);
  return (
    <div className="info">
      {info.isPending && <p>{t('common.loading')}</p>}
      <ErrorMessage error={info.error} />
      {info.data && (
        <Editor
          key={info.data.options}
          target={target}
          canWrite={canWrite}
          options={info.data.options}
          onChanged={(op) => {
            setSaved(true);
            onChanged(op);
          }}
        />
      )}
      {saved && <p className="success" role="status">{t('common.saved')}</p>}
    </div>
  );
}

function Editor({ target, canWrite, options, onChanged }: { target: ObjectTarget; canWrite: boolean; options: string; onChanged: (op: AdminOp) => void }) {
  const { t } = useTranslation();
  const url = `/connections/${target.connectionId}`;
  const object = { db: target.database, name: target.name };
  const current = JSON.parse(options) as { validator?: object; validationLevel?: string; validationAction?: string };
  const [text, setText] = useState(() => (current.validator ? JSON.stringify(current.validator, null, 2) : '{}'));
  const [rules, setRules] = useState<Rule[] | null>(() => toRules(text));
  const [level, setLevel] = useState(current.validationLevel ?? 'strict');
  const [action, setAction] = useState(current.validationAction ?? 'error');
  const editor = useRef<{ text: () => string; setValue: (v: string) => void } | null>(null);

  const validator = () => (rules ? toText(rules) : (editor.current?.text() ?? text));
  const test = useMutation({
    mutationFn: async () => {
      const rule = JSON.parse(validator()) as object;
      // Les documents que la règle refuserait.
      const filter = Object.keys(rule).length ? JSON.stringify({ $nor: [rule] }) : '{"_id": {"$exists": false}}';
      const [{ count }, found] = await Promise.all([
        api<{ count: number }>(`${url}/mongo/count`, 'POST', { ...object, filter }),
        api<MongoFindResult>(`${url}/mongo/find`, 'POST', { ...object, filter, sort: [], limit: 5 }),
      ]);
      return { count, samples: found.documents };
    },
  });
  const save = useMutation({
    mutationFn: async () => {
      const op: AdminOp = { kind: 'setValidation', name: target.name, validator: validator(), level: level as 'strict', action: action as 'error' };
      await api(`${url}/admin`, 'POST', { db: target.database, op });
      return op;
    },
    onSuccess: onChanged,
  });
  const proposal = useMutation({
    mutationFn: () => api<MongoSchema>(`${url}/mongo/schema?${params(object)}`),
    onSuccess: (schema) => {
      const next = propose(schema);
      setRules(next);
      setText(toText(next));
    },
  });
  const set = (i: number, patch: Partial<Rule>) => {
    setRules(rules!.map((r, j) => (j === i ? { ...r, ...patch, ...('type' in patch ? { rest: Object.fromEntries(Object.entries(r.rest).filter(([k]) => k !== 'bsonType')) } : {}) } : r)));
    test.reset();
  };

  return (
    <>
      <div className="actions">
        <button type="button" className="toggle-button" aria-pressed={!!rules} disabled={!rules && !toRules(text)} onClick={() => setRules(toRules(validator()))}>{t('mongo.visual')}</button>
        <button type="button" className="toggle-button" aria-pressed={!rules} onClick={() => { setText(validator()); setRules(null); }}>JSON</button>
        {canWrite && <button type="button" disabled={proposal.isPending} onClick={() => proposal.mutate()}>{t('mongo.propose')}</button>}
      </div>
      {rules ? (
        <fieldset disabled={!canWrite}>
          <legend>$jsonSchema</legend>
          {rules.map((r, i) => (
            <div className="actions" key={i}>
              <input aria-label={`${t('mongo.field')} ${i + 1}`} placeholder={t('mongo.field')} value={r.name} onChange={(e) => set(i, { name: e.target.value })} />
              <select aria-label={`${t('mongo.type')} ${i + 1}`} value={r.type} onChange={(e) => set(i, { type: e.target.value })}>
                {BSON_TYPES.map((type) => <option key={type} value={type}>{type || (r.rest.bsonType ? [r.rest.bsonType].flat().join(' | ') : t('mongo.anyType'))}</option>)}
              </select>
              <label className="check"><input type="checkbox" checked={r.required} onChange={(e) => set(i, { required: e.target.checked })} /> {t('mongo.required')}</label>
              <input aria-label={`${t('mongo.description')} ${i + 1}`} placeholder={t('mongo.description')} value={r.description} onChange={(e) => set(i, { description: e.target.value })} />
              <button type="button" aria-label={`${t('common.delete')} ${i + 1}`} onClick={() => setRules(rules.filter((_, j) => j !== i))}>×</button>
            </div>
          ))}
          <div><button type="button" onClick={() => setRules([...rules, { name: '', type: 'string', required: false, description: '', rest: {} }])}>{t('mongo.addRule')}</button></div>
        </fieldset>
      ) : (
        <Suspense fallback={<p>{t('common.loading')}</p>}>
          <CodeEditor initial={text} language="json" tables={[]} completions={KEYWORDS} label={t('mongo.validator')} onChange={setText} onRun={() => test.mutate()} handle={editor} />
        </Suspense>
      )}
      <div className="actions">
        <Field label={t('mongo.level')}>
          <select value={level} disabled={!canWrite} onChange={(e) => setLevel(e.target.value)}>
            {VALIDATION_LEVELS.map((l) => <option key={l} value={l}>{l}</option>)}
          </select>
        </Field>
        <Field label={t('mongo.onViolation')}>
          <select value={action} disabled={!canWrite} onChange={(e) => setAction(e.target.value)}>
            {VALIDATION_ACTIONS.map((a) => <option key={a} value={a}>{a}</option>)}
          </select>
        </Field>
      </div>
      <div className="actions">
        <button type="button" disabled={test.isPending} onClick={() => test.mutate()}>{t('mongo.testValidator')}</button>
        {canWrite && <button type="button" className="primary" disabled={save.isPending} onClick={() => save.mutate()}>{t('common.save')}</button>}
      </div>
      <ErrorMessage error={test.error ?? save.error ?? proposal.error} />
      {test.data && (
        <>
          <p className={test.data.count ? 'error' : 'success'} role="status">{t('mongo.invalid', { count: test.data.count })}</p>
          {test.data.samples.length > 0 && <pre>{test.data.samples.join('\n')}</pre>}
        </>
      )}
    </>
  );
}
