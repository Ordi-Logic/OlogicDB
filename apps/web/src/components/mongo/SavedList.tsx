import { useTranslation } from 'react-i18next';
import { Icon } from '../Icon';

export interface Entry {
  id: string;
  text: string;
  label?: string;
  at: number;
  ok?: boolean;
}

/** Historique ou favoris : cliquer recharge, la corbeille retire. */
export function SavedList({ title, entries, onLoad, onRemove }: { title: string; entries: Entry[]; onLoad: (text: string) => void; onRemove: (id: string) => void }) {
  const { t } = useTranslation();
  return (
    <details>
      <summary>{title} ({entries.length})</summary>
      <ul>
        {entries.map((e) => (
          <li key={e.id}>
            <button type="button" className="query-entry" title={e.text} onClick={() => onLoad(e.text)}>
              {e.label ?? e.text.replace(/\s+/g, ' ')}
            </button>
            <small className={e.ok === false ? 'error' : 'muted'}>{new Date(e.at).toLocaleString()}</small>
            <button type="button" className="icon-button" aria-label={`${t('common.delete')} ${e.label ?? e.text}`} onClick={() => onRemove(e.id)}><Icon name="trash" /></button>
          </li>
        ))}
      </ul>
    </details>
  );
}
