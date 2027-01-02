import type { KeyboardEvent, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../api';
import { Icon, type IconName } from './Icon';

export function ErrorMessage({ error }: { error: unknown }) {
  const { t } = useTranslation();
  if (!error) return null;
  const code = error instanceof ApiError ? error.code : 'internal';
  const detail = error instanceof ApiError ? error.detail : undefined;
  return (
    <p className="error" role="alert">
      {t(`errors.${code}`)}
      {detail ? ` : ${detail}` : ''}
    </p>
  );
}

export function Field({ label, help, children }: { label: string; help?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {help && <small>{help}</small>}
    </label>
  );
}

export interface TabItem<T extends string> {
  id: T;
  label: string;
  disabled?: boolean;
  /** Affiche une icône à la place du libellé, qui reste son nom accessible et son infobulle. */
  icon?: IconName;
}

/** Onglets, ou bouton divisé si les éléments ont une icône ou si `segmented` est demandé : un seul est choisi ; les flèches, Début et Fin passent de l'un à l'autre. */
export function Tabs<T extends string>({ items, value, onChange, segmented }: { items: readonly TabItem<T>[]; value: T; onChange: (id: T) => void; segmented?: boolean }) {
  const move = (e: KeyboardEvent<HTMLDivElement>) => {
    const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]:not(:disabled)')];
    const at = buttons.indexOf(e.target as HTMLButtonElement);
    const to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: buttons.length - 1 }[e.key];
    if (to === undefined || at < 0) return;
    e.preventDefault();
    const next = buttons[(to + buttons.length) % buttons.length]!;
    next.focus();
    next.click();
  };
  return (
    <div className={segmented || items.every((i) => i.icon) ? 'segmented' : 'subtabs'} role="tablist" onKeyDown={move}>
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="tab"
          aria-selected={value === item.id}
          aria-label={item.icon && item.label}
          title={item.icon && item.label}
          tabIndex={value === item.id ? 0 : -1}
          disabled={item.disabled}
          onClick={() => value !== item.id && onChange(item.id)}
        >
          {item.icon ? <Icon name={item.icon} /> : item.label}
        </button>
      ))}
    </div>
  );
}
