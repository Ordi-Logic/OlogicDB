import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api';
import { params, type ObjectTarget } from '../Tree';
import { ErrorMessage } from '../ui';
import { SavedList, type Entry } from './SavedList';

/** Historique et favoris des filtres d'une collection, propres à l'utilisateur. */
export function useSavedFilters(target: ObjectTarget) {
  const client = useQueryClient();
  const url = `/connections/${target.connectionId}`;
  const object = { db: target.database, name: target.name };
  const key = ['filters', target.connectionId, target.database, target.name];
  const refresh = () => client.invalidateQueries({ queryKey: key });
  const saved = useQuery({ queryKey: key, queryFn: () => api<Entry[]>(`${url}/mongo/filters?${params(object)}`) });
  const save = useMutation({ mutationFn: (entry: { filter: string; label?: string }) => api(`${url}/mongo/filters`, 'POST', { ...object, ...entry }), onSuccess: refresh });
  const remove = useMutation({ mutationFn: (id: string) => api(`${url}/queries/${id}`, 'DELETE'), onSuccess: refresh });
  return { entries: saved.data ?? [], save, remove, error: saved.error ?? save.error ?? remove.error };
}

export function SavedFilters({ saved, applied, onLoad }: { saved: ReturnType<typeof useSavedFilters>; applied: string; onLoad: (filter: string) => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const list = (title: string, entries: Entry[]) => <SavedList title={title} entries={entries} onLoad={onLoad} onRemove={(id) => saved.remove.mutate(id)} />;
  return (
    <div className="query-lists">
      {list(t('mongo.favorites'), saved.entries.filter((e) => e.label))}
      {list(t('mongo.history'), saved.entries.filter((e) => !e.label))}
      {applied && (
        <div className="actions">
          <input aria-label={t('mongo.favoriteName')} placeholder={t('mongo.favoriteName')} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          <button type="button" disabled={!name.trim()} onClick={() => { saved.save.mutate({ filter: applied, label: name.trim() }); setName(''); }}>{t('mongo.addFavorite')}</button>
        </div>
      )}
      <ErrorMessage error={saved.error} />
    </div>
  );
}
