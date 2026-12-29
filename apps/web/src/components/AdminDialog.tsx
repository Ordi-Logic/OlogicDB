import { useMutation } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  CAPABILITIES, destroys, GRANT_LEVELS, type AdminKind, type AdminOp, type ColumnInfo, type ColumnSpec, type DefaultSpec, type Engine, type GrantLevel, GRANULARITIES, type CollectionOptions } from '@ologicdb/shared/model';
import { api } from '../api';
import { Modal } from './Modal';
import { ErrorMessage, Field } from './ui';

export interface AdminContext {
  connectionId: string;
  engine: Engine;
  database: string;
}
/** Ce que l'action vise déjà ; le reste est saisi dans le dialogue. */
export interface AdminRequest {
  kind: AdminKind;
  schema?: string;
  name?: string;
  column?: string;
  index?: string;
  username?: string;
  host?: string;
  /** Colonne avant modification. */
  current?: ColumnInfo;
  /** Colonnes ou champs proposés pour un index. */
  fields?: string[];
  collections?: string[];
}

const TYPES: Record<Engine, string[]> = {
  postgres: ['integer', 'bigint', 'numeric(12,2)', 'text', 'varchar(255)', 'boolean', 'date', 'timestamp', 'timestamptz', 'uuid', 'jsonb', 'bytea'],
  mysql: ['int', 'bigint', 'decimal(12,2)', 'varchar(255)', 'text', 'boolean', 'date', 'datetime', 'timestamp', 'json', 'blob'],
  mariadb: ['int', 'bigint', 'decimal(12,2)', 'varchar(255)', 'text', 'boolean', 'date', 'datetime', 'timestamp', 'json', 'blob'],
  mssql: ['int', 'bigint', 'decimal(12,2)', 'nvarchar(255)', 'nvarchar(max)', 'bit', 'date', 'datetime2', 'uniqueidentifier', 'varbinary(max)'],
  oracle: ['integer', 'number(12,2)', 'varchar2(255 char)', 'nvarchar2(255)', 'clob', 'date', 'timestamp', 'timestamp with time zone', 'raw(16)', 'blob'],
  sqlite: ['integer', 'real', 'text', 'blob', 'numeric'],
  mongodb: [],
};

interface ColumnDraft {
  name: string;
  type: string;
  nullable: boolean;
  primaryKey: boolean;
  autoIncrement: boolean;
  defaultKind: 'keep' | 'none' | 'value' | 'now';
  defaultValue: string;
}
const emptyColumn = (type: string): ColumnDraft => ({ name: '', type, nullable: true, primaryKey: false, autoIncrement: false, defaultKind: 'none', defaultValue: '' });

const defaultOf = (c: ColumnDraft): DefaultSpec | undefined =>
  c.defaultKind === 'value' ? { kind: 'value', value: c.defaultValue } : c.defaultKind === 'now' ? { kind: 'now' } : undefined;
const columnSpec = ({ defaultKind, defaultValue, ...c }: ColumnDraft): ColumnSpec => ({ ...c, default: defaultOf({ ...c, defaultKind, defaultValue }) });

function DefaultFields({ column, onChange, keep }: { column: ColumnDraft; onChange: (patch: Partial<ColumnDraft>) => void; keep?: string | null }) {
  const { t } = useTranslation();
  return (
    <>
      <select aria-label={t('admin.default')} value={column.defaultKind} onChange={(e) => onChange({ defaultKind: e.target.value as ColumnDraft['defaultKind'] })}>
        {keep !== undefined && <option value="keep">{t('admin.keepDefault', { value: keep ?? '—' })}</option>}
        <option value="none">{t('admin.noDefault')}</option>
        <option value="value">{t('admin.valueDefault')}</option>
        <option value="now">{t('admin.nowDefault')}</option>
      </select>
      {column.defaultKind === 'value' && (
        <input aria-label={t('admin.defaultValue')} placeholder={t('admin.defaultValue')} value={column.defaultValue} onChange={(e) => onChange({ defaultValue: e.target.value })} />
      )}
    </>
  );
}

function ColumnFields({ column, onChange, withKey }: { column: ColumnDraft; onChange: (patch: Partial<ColumnDraft>) => void; withKey: boolean }) {
  const { t } = useTranslation();
  const check = (key: 'nullable' | 'primaryKey' | 'autoIncrement') => (
    <label className="check">
      <input type="checkbox" checked={column[key]} onChange={(e) => onChange({ [key]: e.target.checked })} />
      {t(`admin.${key}`)}
    </label>
  );
  return (
    <div className="actions column-fields">
      <input required aria-label={t('admin.columnName')} placeholder={t('admin.columnName')} value={column.name} onChange={(e) => onChange({ name: e.target.value })} />
      <input required aria-label={t('admin.type')} placeholder={t('admin.type')} list="column-types" value={column.type} onChange={(e) => onChange({ type: e.target.value })} />
      {check('nullable')}
      {withKey && check('primaryKey')}
      {withKey && check('autoIncrement')}
      <DefaultFields column={column} onChange={onChange} />
    </div>
  );
}

export function AdminDialog({ context, request, onClose, onDone }: {
  context: AdminContext; request: AdminRequest; onClose: () => void; onDone: (op: AdminOp) => void;
}) {
  const { t } = useTranslation();
  const { engine, database, connectionId } = context;
  const { kind, schema, current } = request;
  const documents = CAPABILITIES[engine].documents;
  const hosts = engine === 'mysql' || engine === 'mariadb';
  const firstType = TYPES[engine][0] ?? 'text';

  const [text, setText] = useState({
    name: '', to: '', collection: '', definition: documents ? '[\n  { "$match": {} }\n]' : 'select ', source: request.collections?.[0] ?? '',
    index: '', username: '', host: hosts ? '%' : '', password: '', confirm: '',
  });
  const [unique, setUnique] = useState(false);
  const [creation, setCreation] = useState({ type: 'standard', size: '', max: '', timeField: '', metaField: '', granularity: 'seconds', expire: '', validator: '' });
  const choose = (key: keyof typeof creation) => ({
    value: creation[key],
    onChange: (e: { target: { value: string } }) => edit(setCreation)({ ...creation, [key]: e.target.value }),
  });
  const collectionOptions = (): CollectionOptions | undefined => {
    const validator = creation.validator.trim() || undefined;
    switch (creation.type) {
      case 'capped':
        return { capped: { size: Number(creation.size), max: creation.max ? Number(creation.max) : undefined }, validator };
      case 'timeseries':
        return {
          timeseries: {
            timeField: creation.timeField, metaField: creation.metaField || undefined, granularity: creation.granularity as 'seconds',
            expireAfterSeconds: creation.expire ? Number(creation.expire) : undefined,
          },
        };
      case 'gridfs':
        return { gridfs: true };
      default:
        return validator ? { validator } : undefined;
    }
  };
  const [level, setLevel] = useState<GrantLevel>('read');
  const [columns, setColumns] = useState<ColumnDraft[]>(() =>
    current
      ? [{ ...emptyColumn(current.type), name: current.name, nullable: current.nullable, defaultKind: 'keep' }]
      : kind === 'createTable'
        ? [{ ...emptyColumn(firstType), name: 'id', nullable: false, primaryKey: true, autoIncrement: engine !== 'sqlite' }]
        : [emptyColumn(firstType)],
  );
  const [indexColumns, setIndexColumns] = useState([{ name: request.fields?.[0] ?? '', dir: 'asc' as 'asc' | 'desc' }]);
  const [statements, setStatements] = useState<string[] | null>(null);

  /** Toute modification de la saisie rend l'aperçu caduc. */
  const edit = <T,>(set: (value: T) => void) => (value: T) => {
    set(value);
    setStatements(null);
  };
  const field = (key: keyof typeof text) => ({
    value: text[key],
    onChange: (e: { target: { value: string } }) => {
      setText({ ...text, [key]: e.target.value });
      if (key !== 'confirm') setStatements(null);
    },
  });
  const patchColumn = (i: number) => (patch: Partial<ColumnDraft>) => edit(setColumns)(columns.map((c, j) => (j === i ? { ...c, ...patch } : c)));

  function operation(): AdminOp {
    const object = { schema, name: request.name ?? text.name };
    const account = { username: request.username ?? text.username, host: hosts ? (request.host ?? text.host) : undefined };
    switch (kind) {
      case 'createDatabase':
        return { kind, name: text.name, collection: documents ? text.collection : undefined };
      case 'dropDatabase':
        return { kind, name: database };
      case 'createTable':
        return documents ? { kind, ...object, columns: [], options: collectionOptions() } : { kind, ...object, columns: columns.map(columnSpec) };
      case 'renameTable':
        return { kind, ...object, to: text.to };
      case 'truncateTable':
      case 'dropTable':
      case 'dropView':
        return { kind, ...object };
      case 'addColumn':
        return { kind, ...object, column: columnSpec(columns[0]!) };
      case 'alterColumn': {
        const next = columns[0]!;
        return {
          kind, ...object, column: current!.name,
          type: next.type !== current!.type ? next.type : undefined,
          nullable: next.nullable !== current!.nullable ? next.nullable : undefined,
          default: next.defaultKind === 'keep' ? undefined : (defaultOf(next) ?? null),
        };
      }
      case 'renameColumn':
        return { kind, ...object, column: request.column!, to: text.to };
      case 'dropColumn':
        return { kind, ...object, column: request.column! };
      case 'createIndex':
        return { kind, ...object, index: text.index, unique, columns: indexColumns };
      case 'dropIndex':
        return { kind, ...object, index: request.index! };
      // Saisie dans l'onglet Validation, jamais par cette fenêtre.
      case 'setValidation':
        return { kind, ...object, validator: text.definition, level: 'strict', action: 'error' };
      case 'updateView':
        return { kind, ...object, definition: text.definition, source: text.source };
      case 'createView':
        return { kind, ...object, definition: text.definition, source: documents ? text.source : undefined };
      case 'createUser':
      case 'setPassword':
        return { kind, ...account, password: text.password };
      case 'grant':
        return { kind, ...account, level };
      case 'dropUser':
      case 'revoke':
        return { kind, ...account };
    }
  }

  const url = `/connections/${connectionId}/admin`;
  const preview = useMutation({
    mutationFn: () => api<{ statements: string[] }>(url, 'POST', { db: database, op: operation(), preview: true }),
    onSuccess: (data) => setStatements(data.statements),
  });
  const execute = useMutation({
    mutationFn: async () => {
      const op = operation();
      await api(url, 'POST', { db: database, op, confirm: text.confirm });
      return op;
    },
    onSuccess: onDone,
  });

  // Sans rien à saisir, l'aperçu s'affiche directement.
  const immediate = ['dropDatabase', 'truncateTable', 'dropTable', 'dropView', 'dropColumn', 'dropIndex', 'dropUser', 'revoke'].includes(kind);
  const started = useRef(false);
  useEffect(() => {
    if (immediate && !started.current) {
      started.current = true;
      preview.mutate();
    }
  });

  const expected = immediate ? destroys(operation()) : null;
  const ready = statements !== null && (expected === null || text.confirm === expected);
  const target = request.column ?? request.index ?? request.username ?? request.name ?? (kind === 'dropDatabase' ? database : '');

  return (
    <Modal title={`${kind === 'createTable' ? t(documents ? 'admin.newCollection' : 'admin.newTable') : t(`admin.ops.${kind}`)}${target ? ` : ${target}` : ''}`} onClose={onClose} onSubmit={() => (ready ? execute.mutate() : preview.mutate())}>
      <datalist id="column-types">{TYPES[engine].map((type) => <option key={type} value={type} />)}</datalist>

      {kind === 'createDatabase' && (
        <>
          <Field label={t('admin.databaseName')}><input required autoFocus {...field('name')} /></Field>
          {documents && <Field label={t('admin.firstCollection')}><input required {...field('collection')} /></Field>}
        </>
      )}
      {(kind === 'createTable' || kind === 'createView') && (
        <Field label={t(kind === 'createView' ? 'admin.viewName' : documents ? 'admin.collectionName' : 'admin.tableName')}>
          <input required autoFocus {...field('name')} />
        </Field>
      )}
      {kind === 'createTable' && documents && (
        <>
          <Field label={t('mongo.collectionType')}>
            <select {...choose('type')}>
              {['standard', 'capped', 'timeseries', 'gridfs'].map((type) => <option key={type} value={type}>{t(`mongo.create.${type}`)}</option>)}
            </select>
          </Field>
          {creation.type === 'capped' && (
            <>
              <Field label={t('mongo.create.size')}><input type="number" min={1} required {...choose('size')} /></Field>
              <Field label={t('mongo.create.max')}><input type="number" min={1} {...choose('max')} /></Field>
            </>
          )}
          {creation.type === 'timeseries' && (
            <>
              <Field label={t('mongo.create.timeField')}><input required {...choose('timeField')} /></Field>
              <Field label={t('mongo.create.metaField')}><input {...choose('metaField')} /></Field>
              <Field label={t('mongo.create.granularity')}>
                <select {...choose('granularity')}>{GRANULARITIES.map((g) => <option key={g} value={g}>{g}</option>)}</select>
              </Field>
              <Field label={t('mongo.create.expire')}><input type="number" min={1} {...choose('expire')} /></Field>
            </>
          )}
          {(creation.type === 'standard' || creation.type === 'capped') && (
            <Field label={t('mongo.create.validator')}>
              <textarea className="document" rows={4} spellCheck={false} {...choose('validator')} />
            </Field>
          )}
        </>
      )}
      {kind === 'createTable' && !documents && (
        <fieldset>
          <legend>{t('structure.columns')}</legend>
          {columns.map((c, i) => (
            <div key={i} className="column-row">
              <ColumnFields column={c} onChange={patchColumn(i)} withKey />
              <button type="button" aria-label={t('admin.removeColumn')} disabled={columns.length === 1} onClick={() => edit(setColumns)(columns.filter((_, j) => j !== i))}>×</button>
            </div>
          ))}
          <div><button type="button" onClick={() => edit(setColumns)([...columns, emptyColumn(firstType)])}>{t('admin.moreColumn')}</button></div>
        </fieldset>
      )}
      {kind === 'addColumn' && <ColumnFields column={columns[0]!} onChange={patchColumn(0)} withKey={false} />}
      {kind === 'alterColumn' && (
        <>
          <Field label={t('admin.type')}><input required list="column-types" value={columns[0]!.type} onChange={(e) => patchColumn(0)({ type: e.target.value })} /></Field>
          <label className="check">
            <input type="checkbox" checked={columns[0]!.nullable} onChange={(e) => patchColumn(0)({ nullable: e.target.checked })} />
            {t('admin.nullable')}
          </label>
          <div className="actions"><DefaultFields column={columns[0]!} onChange={patchColumn(0)} keep={current!.default} /></div>
        </>
      )}
      {(kind === 'renameTable' || kind === 'renameColumn') && <Field label={t('admin.newName')}><input required autoFocus {...field('to')} /></Field>}
      {kind === 'createIndex' && (
        <>
          <Field label={t('admin.indexName')}><input required autoFocus {...field('index')} /></Field>
          <datalist id="index-fields">{request.fields?.map((f) => <option key={f} value={f} />)}</datalist>
          {indexColumns.map((c, i) => (
            <div key={i} className="actions">
              <input required list="index-fields" aria-label={t('admin.columnName')} value={c.name}
                onChange={(e) => edit(setIndexColumns)(indexColumns.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
              <select aria-label={t('builder.direction')} value={c.dir}
                onChange={(e) => edit(setIndexColumns)(indexColumns.map((x, j) => (j === i ? { ...x, dir: e.target.value as 'asc' | 'desc' } : x)))}>
                <option value="asc">{t('builder.asc')}</option>
                <option value="desc">{t('builder.desc')}</option>
              </select>
              <button type="button" aria-label={t('admin.removeColumn')} disabled={indexColumns.length === 1} onClick={() => edit(setIndexColumns)(indexColumns.filter((_, j) => j !== i))}>×</button>
            </div>
          ))}
          <div><button type="button" onClick={() => edit(setIndexColumns)([...indexColumns, { name: '', dir: 'asc' }])}>{t('admin.moreColumn')}</button></div>
          <label className="check">
            <input type="checkbox" checked={unique} onChange={(e) => edit(setUnique)(e.target.checked)} />
            {t('structure.unique')}
          </label>
        </>
      )}
      {kind === 'createView' && (
        <>
          {documents && (
            <Field label={t('admin.source')}>
              <select {...field('source')}>{request.collections?.map((c) => <option key={c}>{c}</option>)}</select>
            </Field>
          )}
          <Field label={t(documents ? 'admin.pipeline' : 'admin.definition')}>
            <textarea className="document" rows={8} spellCheck={false} required {...field('definition')} />
          </Field>
        </>
      )}
      {kind === 'createUser' && (
        <>
          <Field label={t('users.username')}><input required autoFocus autoComplete="off" {...field('username')} /></Field>
          {hosts && <Field label={t('admin.host')} help={t('admin.hostHelp')}><input required {...field('host')} /></Field>}
        </>
      )}
      {(kind === 'createUser' || kind === 'setPassword') && (
        <Field label={t('users.password')} help={t('admin.passwordHelp')}>
          <input type="password" autoComplete="new-password" required minLength={8} {...field('password')} />
        </Field>
      )}
      {kind === 'grant' && (
        <Field label={t('admin.level', { database })}>
          <select value={level} onChange={(e) => edit(setLevel)(e.target.value as GrantLevel)}>
            {GRANT_LEVELS.map((l) => <option key={l} value={l}>{t(`admin.levels.${l}`)}</option>)}
          </select>
        </Field>
      )}

      {documents && (kind === 'dropTable' || kind === 'truncateTable') && <p className="muted">{t('mongo.trash.bypass')}</p>}
      {statements && (
        <>
          <p className="muted">{statements.length ? t('admin.previewHelp') : t('admin.nothing')}</p>
          {statements.length > 0 && <pre>{statements.join(';\n')}</pre>}
        </>
      )}
      {statements && expected !== null && (
        <Field label={t('admin.confirm', { name: expected })}><input autoComplete="off" {...field('confirm')} /></Field>
      )}
      <ErrorMessage error={execute.error ?? preview.error} />
      <div className="actions">
        {statements?.length ? (
          <button key="run" className={expected === null ? 'primary' : 'danger'} disabled={!ready || execute.isPending}>{t('admin.execute')}</button>
        ) : (
          <button key="preview" className="primary" disabled={preview.isPending}>{t('admin.preview')}</button>
        )}
        <button type="button" onClick={onClose}>{t('common.cancel')}</button>
      </div>
    </Modal>
  );
}
