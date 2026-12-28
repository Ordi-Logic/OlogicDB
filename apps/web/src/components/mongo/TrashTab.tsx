import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { TRASH_DAYS_MAX, type MongoTrash } from '@ologicdb/shared/model';
import { api } from '../../api';
import { Modal } from '../Modal';
import { params, type ObjectTarget } from '../Tree';
import { ErrorMessage, Field } from '../ui';

const PAGE = 20;

/** Réglage de la corbeille d'une collection, puis ses documents supprimés. */
export function TrashTab({ target, canWrite }: { target: ObjectTarget; canWrite: boolean }) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  /** Saisie en cours ; null tant qu'on n'a rien changé. */
  const [days, setDays] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);

  const url = `/connections/${target.connectionId}/mongo/trash`;
  const object = { db: target.database, name: target.name };
  const scope = ['data', target.connectionId, target.database, undefined, target.name];
  const query = useQuery({
    queryKey: [...scope, 'trash', offset],
    queryFn: () => api<MongoTrash>(`${url}?${params(object)}&offset=${offset}&limit=${PAGE}`),
    placeholderData: keepPreviousData,
    staleTime: 0,
  });
  const done = async () => {
    setSelected(new Set());
    setConfirm(null);
    setDays(null);
    setOffset(0);
    await client.invalidateQueries({ queryKey: scope });
  };
  const configure = useMutation({ mutationFn: (value: number | null) => api(url, 'PUT', { ...object, days: value }), onSuccess: done });
  const restore = useMutation({
    mutationFn: () => api<{ restored: number; skipped: number }>(`${url}/restore`, 'POST', { ...object, keys: chosen }),
    onSuccess: done,
  });
  const purge = useMutation({
    mutationFn: (body: object) => api(`${url}/purge`, 'POST', { ...object, ...body }),
    onSuccess: done,
  });

  const data = query.data;
  const entries = data?.entries ?? [];
  const chosen = entries.map((e) => e.key).filter((k) => selected.has(k._id));
  const toggle = (id: string) => {
    const next = new Set(selected);
    if (!next.delete(id)) next.add(id);
    setSelected(next);
  };

  if (query.isPending) return <p>{t('common.loading')}</p>;
  if (!data) return <ErrorMessage error={query.error} />;
  if (!data.eligible) return <p className="muted">{t('mongo.trash.unavailable')}</p>;
  const enabled = data.days !== null;
  /** La valeur affichée est celle qui sera envoyée. */
  const retention = days ?? String(data.days ?? 30);
  return (
    <div className="data">
      <p>{!enabled ? t('mongo.trash.off') : data.days ? t('mongo.trash.kept', { count: data.days }) : t('mongo.trash.forever')}</p>
      <p className="muted">{t('mongo.trash.bypass')}</p>
      {canWrite && (
        <form
          className="actions"
          onSubmit={(e) => {
            e.preventDefault();
            configure.mutate(Number(retention));
          }}
        >
          <label>
            {t('mongo.trash.days')}{' '}
            <input type="number" min={0} max={TRASH_DAYS_MAX} required value={retention} onChange={(e) => setDays(e.target.value)} />
          </label>
          <button disabled={configure.isPending}>{t(enabled ? 'common.save' : 'mongo.trash.enable')}</button>
          {enabled && <button type="button" onClick={() => configure.mutate(null)} disabled={configure.isPending}>{t('mongo.trash.disable')}</button>}
        </form>
      )}
      <ErrorMessage error={query.error ?? configure.error ?? restore.error ?? (confirm === null ? purge.error : null)} />
      {restore.data && (
        <p role="status">
          {t('mongo.trash.restored', { count: restore.data.restored })}
          {restore.data.skipped > 0 && ` ${t('mongo.trash.skipped', { count: restore.data.skipped })}`}
        </p>
      )}

      <div className="actions toolbar">
        {canWrite && (
          <>
            <button disabled={!chosen.length || restore.isPending} onClick={() => restore.mutate()}>{t('mongo.trash.restore')}</button>
            <button
              className="danger"
              disabled={!chosen.length || purge.isPending}
              onClick={() => window.confirm(t('mongo.trash.confirmPurge', { count: chosen.length })) && purge.mutate({ keys: chosen })}
            >
              {t('mongo.trash.purge')}
            </button>
            <button className="danger" disabled={!data.total} onClick={() => { purge.reset(); setConfirm(''); }}>{t('mongo.trash.empty')}</button>
          </>
        )}
        <span className="spacer" />
        <span>{t('data.total', { count: data.total })}</span>
        <button aria-label={t('data.previous')} disabled={offset === 0} onClick={() => { setSelected(new Set()); setOffset(Math.max(0, offset - PAGE)); }}>‹</button>
        <span>{entries.length ? `${offset + 1}–${offset + entries.length}` : '0'}</span>
        <button aria-label={t('data.next')} disabled={offset + PAGE >= data.total} onClick={() => { setSelected(new Set()); setOffset(offset + PAGE); }}>›</button>
      </div>

      {entries.length > 0 && (
        <div className="scroll">
          <table>
            <thead><tr>{canWrite && <th />}<th>{t('mongo.trash.deletedAt')}</th><th>{t('mongo.trash.document')}</th></tr></thead>
            <tbody>
              {entries.map((entry, i) => (
                <tr key={entry.key._id}>
                  {canWrite && (
                    <td>
                      <input type="checkbox" aria-label={`${t('mongo.select')} ${offset + i + 1}`} checked={selected.has(entry.key._id)} onChange={() => toggle(entry.key._id)} />
                    </td>
                  )}
                  <td>{entry.deletedAt && new Date(entry.deletedAt).toLocaleString(i18n.language)}</td>
                  <td><pre>{entry.document}</pre></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {confirm !== null && (
        <Modal title={t('mongo.trash.empty')} onClose={() => setConfirm(null)} onSubmit={() => confirm === target.name && purge.mutate({ confirm })}>
          <Field label={t('admin.confirm', { name: target.name })}><input autoFocus autoComplete="off" value={confirm} onChange={(e) => setConfirm(e.target.value)} /></Field>
          <ErrorMessage error={purge.error} />
          <div className="actions">
            <button className="danger" disabled={confirm !== target.name || purge.isPending}>{t('mongo.trash.empty')}</button>
            <button type="button" onClick={() => setConfirm(null)}>{t('common.cancel')}</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
