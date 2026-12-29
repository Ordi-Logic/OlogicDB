import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal } from '../Modal';
import { ErrorMessage, Field } from '../ui';

/** Sans HTTPS, l'API presse-papiers n'existe pas : on passe par une zone de texte. */
export function copyText(text: string) {
  if (navigator.clipboard) return void navigator.clipboard.writeText(text);
  const area = Object.assign(document.createElement('textarea'), { value: text });
  document.body.append(area);
  area.select();
  document.execCommand('copy');
  area.remove();
}

export interface MenuItem {
  label: string;
  run: () => void;
  danger?: boolean;
  disabled?: boolean;
}

export function ContextMenu({ x, y, title, items, onClose }: { x: number; y: number; title: string; items: MenuItem[]; onClose: () => void }) {
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    first.current?.focus();
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return;
      if (e.type === 'pointerdown' && (e.target as Element).closest('.context-menu')) return;
      onClose();
    };
    for (const type of ['pointerdown', 'keydown', 'resize']) window.addEventListener(type, close);
    return () => {
      for (const type of ['pointerdown', 'keydown', 'resize']) window.removeEventListener(type, close);
    };
  }, [onClose]);
  return (
    <div className="context-menu" role="menu" aria-label={title} style={{ left: Math.min(x, window.innerWidth - 220), top: Math.min(y, window.innerHeight - 140) }}>
      {items.map((item, i) => (
        <button
          key={item.label}
          ref={i === 0 ? first : undefined}
          role="menuitem"
          disabled={item.disabled}
          className={item.danger ? 'danger' : undefined}
          onClick={() => {
            onClose();
            item.run();
          }}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

export type Change = { set: { path: string; value: string } } | { unset: string };

/** Définir ou retirer un champ. Sans `path`, il est saisi : c'est la modification d'une sélection. */
export function FieldDialog({ path, initial, count, error, busy, onClose, onSave }: {
  path?: string; initial?: string; count: number; error: unknown; busy: boolean; onClose: () => void; onSave: (change: Change) => void;
}) {
  const { t } = useTranslation();
  const [field, setField] = useState(path ?? '');
  const [value, setValue] = useState(initial ?? '""');
  const [remove, setRemove] = useState(false);
  return (
    <Modal
      title={path ? `${t('mongo.editField')} : ${path}` : t('mongo.editSelected', { count })}
      onClose={onClose}
      onSubmit={() => onSave(remove ? { unset: field } : { set: { path: field, value } })}
    >
      {!path && (
        <>
          <Field label={t('mongo.field')}><input required autoFocus list="mongo-fields" value={field} onChange={(e) => setField(e.target.value)} /></Field>
          <label className="check">
            <input type="checkbox" checked={remove} onChange={(e) => setRemove(e.target.checked)} /> {t('mongo.removeField')}
          </label>
        </>
      )}
      {!remove && (
        <Field label={t('mongo.newValue')} help={t('mongo.valueHelp')}>
          <textarea className="document" rows={5} spellCheck={false} required value={value} onChange={(e) => setValue(e.target.value)} />
        </Field>
      )}
      <ErrorMessage error={error} />
      <div className="actions">
        <button className="primary" disabled={busy}>{t('common.save')}</button>
        <button type="button" onClick={onClose}>{t('common.cancel')}</button>
      </div>
    </Modal>
  );
}
