import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { Cell, DataPage, Scalar, Values } from '@ologicdb/shared/model';
import { ErrorMessage } from './ui';

export const cellText = (cell: Cell): string => (cell === null ? '' : typeof cell === 'object' ? ('truncated' in cell ? `${cell.truncated}…` : '') : String(cell));

/** Fenêtre modale : le navigateur gère le focus et la touche Échap. */
function Modal({ title, onClose, onSubmit, error, busy, children }: {
  title: string; onClose: () => void; onSubmit: () => void; error: unknown; busy: boolean; children: React.ReactNode;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!ref.current?.open) ref.current?.showModal();
  }, []);
  return (
    <dialog ref={ref} onClose={onClose} aria-label={title}>
      <form
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          onSubmit();
        }}
      >
        <h3>{title}</h3>
        {children}
        <ErrorMessage error={error} />
        <div className="actions">
          <button className="primary" disabled={busy}>{t('common.save')}</button>
          <button type="button" onClick={onClose}>{t('common.cancel')}</button>
        </div>
      </form>
    </dialog>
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
    <Modal {...modal} onSubmit={() => onSave(changes)}>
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
    </Modal>
  );
}

export function DocumentEditor({ initial, onSave, ...modal }: Common & { initial: string; onSave: (document: string) => void }) {
  const { t } = useTranslation();
  const [text, setText] = useState(initial);
  return (
    <Modal {...modal} onSubmit={() => onSave(text)}>
      <textarea className="document" aria-label={t('data.document')} spellCheck={false} rows={20} value={text} onChange={(e) => setText(e.target.value)} />
      <small>{t('data.documentHelp')}</small>
    </Modal>
  );
}
