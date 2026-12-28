import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { wrapperOf } from '@ologicdb/shared/model';
import type { Json } from './format';

/** Extrait d'un `$jsonSchema` ce qui aide la saisie. */
export interface Schema {
  bsonType?: string | string[];
  enum?: unknown[];
  required?: string[];
  properties?: Record<string, Schema>;
  items?: Schema;
  description?: string;
}

const TYPES = ['string', 'number', 'double', 'long', 'decimal', 'boolean', 'date', 'objectId', 'null', 'object', 'array', 'other'] as const;
type Type = (typeof TYPES)[number];

const WRAPPER_TYPES: Record<string, Type> = { $numberDouble: 'double', $numberLong: 'long', $numberDecimal: 'decimal', $date: 'date', $oid: 'objectId' };
const FROM_SCHEMA: Record<string, Type> = {
  string: 'string', int: 'number', number: 'number', double: 'double', long: 'long', decimal: 'decimal', bool: 'boolean', date: 'date', objectId: 'objectId', null: 'null', object: 'object', array: 'array',
};

function typeOf(value: unknown): Type {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'object') {
    const wrapper = wrapperOf(value);
    return wrapper ? (WRAPPER_TYPES[wrapper] ?? 'other') : 'object';
  }
  return typeof value as 'string' | 'number' | 'boolean';
}

/** Texte saisi → valeur Extended JSON ; `undefined` : texte refusé pour ce type. */
function read(type: Type, text: string): unknown {
  const integer = /^-?\d+$/.test(text);
  const number = text.trim() !== '' && Number.isFinite(Number(text));
  switch (type) {
    case 'string': return text;
    case 'number': return number && (!integer || Number.isSafeInteger(Number(text))) ? Number(text) : undefined;
    case 'double': return number ? { $numberDouble: Number.isInteger(Number(text)) ? Number(text).toFixed(1) : String(Number(text)) } : undefined;
    case 'long': return integer ? { $numberLong: text } : undefined;
    case 'decimal': return number ? { $numberDecimal: text } : undefined;
    case 'date': return Number.isNaN(Date.parse(text)) ? undefined : { $date: new Date(text).toISOString() };
    case 'objectId': return /^[0-9a-f]{24}$/i.test(text) ? { $oid: text } : undefined;
    default:
      try {
        return JSON.parse(text) as unknown;
      } catch {
        return undefined;
      }
  }
}

function textOf(value: unknown): string {
  const wrapper = wrapperOf(value);
  if (!wrapper) return typeof value === 'object' ? JSON.stringify(value) : String(value);
  const inner = (value as Json)[wrapper];
  // Date hors des années ordinaires : { $numberLong } en millisecondes.
  if (wrapper === '$date' && typeof inner !== 'string') return new Date(Number((inner as Json).$numberLong)).toISOString();
  return wrapper in WRAPPER_TYPES ? String(inner) : JSON.stringify(value);
}

const EMPTY: Record<Type, () => unknown> = {
  string: () => '', number: () => 0, double: () => ({ $numberDouble: '0.0' }), long: () => ({ $numberLong: '0' }), decimal: () => ({ $numberDecimal: '0' }),
  boolean: () => false, date: () => ({ $date: new Date().toISOString() }), objectId: () => ({ $oid: '000000000000000000000000' }),
  null: () => null, object: () => ({}), array: () => [], other: () => null,
};

/** Change le type en gardant la saisie quand elle reste lisible. */
const convert = (value: unknown, type: Type) =>
  (type === 'object' || type === 'array' || type === 'null' || type === 'other' ? undefined : type === 'boolean' ? textOf(value) === 'true' : read(type, textOf(value))) ?? EMPTY[type]();

/** Saisie d'une valeur simple : un texte refusé bloque l'enregistrement. */
function Input({ type, value, label, onChange }: { type: Type; value: unknown; label: string; onChange: (v: unknown) => void }) {
  const [text, setText] = useState(() => textOf(value));
  return (
    <input
      aria-label={label}
      spellCheck={false}
      value={text}
      ref={(el) => el?.setCustomValidity(read(type, text) === undefined ? '✗' : '')}
      onChange={(e) => {
        setText(e.target.value);
        const next = read(type, e.target.value);
        if (next !== undefined) onChange(next);
      }}
    />
  );
}

function Node({ name, path, value, schema, onChange, onRemove }: {
  name: string; path: string; value: unknown; schema?: Schema; onChange: (v: unknown) => void; onRemove?: () => void;
}) {
  const { t } = useTranslation();
  const type = typeOf(value);
  const nested = type === 'object' || type === 'array';
  return (
    <li>
      <div className="form-row">
        <span title={schema?.description}>{name}</span>
        <select aria-label={`${t('mongo.type')} ${path}`} value={type} onChange={(e) => onChange(convert(value, e.target.value as Type))}>
          {TYPES.map((x) => <option key={x} value={x}>{x}</option>)}
        </select>
        {schema?.enum ? (
          <select aria-label={path} value={JSON.stringify(value)} onChange={(e) => onChange(JSON.parse(e.target.value))}>
            {[...new Set([JSON.stringify(value), ...schema.enum.map((v) => JSON.stringify(v))])].map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        ) : type === 'boolean' ? (
          <input type="checkbox" aria-label={path} checked={value as boolean} onChange={(e) => onChange(e.target.checked)} />
        ) : nested || type === 'null' ? (
          <span />
        ) : (
          <Input key={type} type={type} label={path} value={value} onChange={onChange} />
        )}
        {onRemove ? <button type="button" aria-label={`${t('common.delete')} ${path}`} onClick={onRemove}>×</button> : <span />}
      </div>
      {nested && <Children value={value as Json | unknown[]} path={path} schema={schema} onChange={onChange} />}
    </li>
  );
}

function Children({ value, path, schema, onChange }: { value: Json | unknown[]; path: string; schema?: Schema; onChange: (v: unknown) => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  /** Identité des lignes d'un tableau : sans elle, retirer un élément déplacerait les saisies. */
  const [ids, setIds] = useState<number[]>(() => (Array.isArray(value) ? value.map((_, i) => i) : []));
  const prefix = path ? `${path}.` : '';
  const create = (field?: Schema) => EMPTY[FROM_SCHEMA[[field?.bsonType].flat()[0] ?? ''] ?? 'string']();

  if (Array.isArray(value)) {
    return (
      <ul className="form-tree">
        {value.map((item, i) => (
          <Node
            key={ids[i] ?? i}
            name={String(i)}
            path={`${prefix}${i}`}
            value={item}
            schema={schema?.items}
            onChange={(v) => onChange(value.map((x, j) => (j === i ? v : x)))}
            onRemove={() => {
              setIds(ids.filter((_, j) => j !== i));
              onChange(value.filter((_, j) => j !== i));
            }}
          />
        ))}
        <li>
          <button type="button" onClick={() => { setIds([...ids, Math.max(-1, ...ids) + 1]); onChange([...value, create(schema?.items)]); }}>{t('mongo.addItem')}</button>
        </li>
      </ul>
    );
  }

  const missing = Object.keys(schema?.properties ?? {}).filter((k) => !(k in value));
  const add = () => {
    if (!name || name in value || name.startsWith('$')) return;
    onChange({ ...value, [name]: create(schema?.properties?.[name]) });
    setName('');
  };
  return (
    <ul className="form-tree">
      {Object.entries(value).map(([key, item]) => (
        <Node
          key={key}
          name={schema?.required?.includes(key) ? `${key} *` : key}
          path={`${prefix}${key}`}
          value={item}
          schema={schema?.properties?.[key]}
          onChange={(v) => onChange(Object.fromEntries(Object.entries(value).map(([k, x]) => [k, k === key ? v : x])))}
          onRemove={path === '' && key === '_id' ? undefined : () => onChange(Object.fromEntries(Object.entries(value).filter(([k]) => k !== key)))}
        />
      ))}
      <li className="actions">
        <input
          list={missing.length ? `${prefix}missing` : undefined}
          aria-label={`${t('mongo.newField')} ${path}`.trim()}
          placeholder={t('mongo.newField')}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              add();
            }
          }}
        />
        {missing.length > 0 && <datalist id={`${prefix}missing`}>{missing.map((m) => <option key={m} value={m} />)}</datalist>}
        <button type="button" onClick={add}>{t('mongo.addField')}</button>
      </li>
    </ul>
  );
}

/** Formulaire typé d'un document en Extended JSON. */
export function DocumentForm({ value, schema, onChange }: { value: Json; schema?: Schema; onChange: (v: Json) => void }) {
  return <Children value={value} path="" schema={schema} onChange={(v) => onChange(v as Json)} />;
}
