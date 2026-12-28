import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { unsafeInteger, type Cell, type DataPage, type Scalar, type Values } from '@ologicdb/shared/model';
import { cellText } from './CellValue';
import { Modal } from './Modal';
import { DocumentForm, type Schema } from './mongo/DocumentForm';
import type { Json } from './mongo/format';
import { ErrorMessage } from './ui';

/** Fenêtre d'édition : enregistrer ou annuler. */
function Editor({ title, onClose, onSubmit, error, busy, children }: {
  title: string; onClose: () => void; onSubmit: () => void; error: unknown; busy: boolean; children: React.ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <Modal title={title} onClose={onClose} onSubmit={onSubmit}>
      {children}
      <ErrorMessage error={error} />
      <div className="actions">
        <button className="primary" disabled={busy}>{t('common.save')}</button>
        <button type="button" onClick={onClose}>{t('common.cancel')}</button>
      </div>
    </Modal>
  );
}

interface Common {
  title: string;
  onClose: () => void;
  error: unknown;
  busy: boolean;
}

/** Ne renvoie que les colonnes touchées : à l'ajout, les autres prennent leur valeur par défaut. */
export function RowEditor({ columns, row, onSave, ...modal }: Common & { columns: DataPage['columns']; row: Cell[] | null; onSave: (values: Values) => void }) {
  const { t } = useTranslation();
  const [changes, setChanges] = useState<Values>({});
  const set = (name: string, value: Scalar | undefined) => {
    const next = { ...changes };
    if (value === undefined) delete next[name];
    else next[name] = value;
    setChanges(next);
  };

  return (
    <Editor {...modal} onSubmit={() => onSave(changes)}>
      {columns.map((column, i) => {
        const original = row?.[i] ?? null;
        const locked = column.readOnly || (original !== null && typeof original === 'object');
        const changed = column.name in changes;
        const value = changed ? changes[column.name]! : original;
        const isNull = changed ? value === null : !!row && original === null;
        const label = `${column.name} (${column.type})`;
        const note =
          original !== null && typeof original === 'object' && 'binary' in original
            ? t('data.binary', { count: original.binary })
            : '';
        return (
          <div key={column.name} className="row-field">
            <span>{label}</span>
            {typeof original === 'boolean' || /^(bool|boolean|bit)$/i.test(column.type) ? (
              <select
                aria-label={label}
                disabled={locked}
                value={value === null ? '' : String(value)}
                onChange={(e) => set(column.name, e.target.value === '' ? undefined : e.target.value === 'true')}
              >
                <option value="">{isNull ? 'NULL' : ''}</option>
                <option value="true">true</option>
                <option value="false">false</option>
              </select>
            ) : (
              <textarea
                aria-label={label}
                rows={Math.min(cellText(value).split('\n').length, 6)}
                disabled={locked}
                placeholder={note || (isNull ? 'NULL' : row ? '' : t('data.defaultValue'))}
                value={cellText(value)}
                onChange={(e) => set(column.name, e.target.value)}
              />
            )}
            <label className="check">
              <input
                type="checkbox"
                disabled={locked}
                checked={isNull}
                onChange={(e) => set(column.name, e.target.checked ? null : row && original === null ? '' : undefined)}
              />
              NULL
            </label>
          </div>
        );
      })}
    </Editor>
  );
}

/** Comme le pilote : la date en secondes, puis du hasard. */
function newObjectId(): string {
  const random = crypto.getRandomValues(new Uint8Array(8));
  return Math.floor(Date.now() / 1000).toString(16).padStart(8, '0') + [...random].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Lecture pour le formulaire : null si le texte n'est pas un document lisible sans perte. */
function asForm(text: string): Json | null {
  if (unsafeInteger(text)) return null;
  try {
    const value = JSON.parse(text) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : null;
  } catch {
    return null;
  }
}

/** JSON, et pour MongoDB (`form`) un formulaire typé aidé par le schéma de validation. */
export function DocumentEditor({ initial, onSave, form, ...modal }: Common & { initial: string; onSave: (document: string) => void; form?: { schema?: Schema } }) {
  const { t } = useTranslation();
  const [text, setText] = useState(initial);
  const [asTree, setAsTree] = useState(false);
  const parsed = asTree ? asForm(text) : null;
  const area = useRef<HTMLTextAreaElement>(null);
  // Remplace la sélection ; Ctrl+Z l'annule comme une saisie.
  const insert = (value: string) => {
    const field = area.current!;
    field.focus();
    field.setRangeText(value, field.selectionStart, field.selectionEnd, 'end');
    setText(field.value);
  };
  return (
    <Editor {...modal} onSubmit={() => onSave(text)}>
      {form && (
        <div className="actions">
          <button type="button" className="toggle-button" aria-pressed={!parsed} onClick={() => setAsTree(false)}>JSON</button>
          <button type="button" className="toggle-button" aria-pressed={!!parsed} disabled={!asForm(text)} onClick={() => setAsTree(true)}>{t('mongo.form')}</button>
        </div>
      )}
      {parsed ? (
        <DocumentForm value={parsed} schema={form?.schema} onChange={(v) => setText(JSON.stringify(v, null, 2))} />
      ) : (
      <>
      <div className="actions">
        <button type="button" onClick={() => insert(`{"$oid": "${newObjectId()}"}`)}>{t('mongo.insertObjectId')}</button>
        <button type="button" onClick={() => insert(`{"$date": "${new Date().toISOString()}"}`)}>{t('mongo.insertDate')}</button>
      </div>
      <textarea ref={area} className="document" aria-label={t('data.document')} spellCheck={false} rows={20} value={text} onChange={(e) => setText(e.target.value)} />
      </>
      )}
      <small>{t('data.documentHelp')}</small>
    </Editor>
  );
}
