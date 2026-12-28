import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MongoRestoreReport } from '@ologicdb/shared/model';
import { api, upload } from '../../api';
import { Modal } from '../Modal';
import type { DatabaseTarget } from '../Tree';
import { ErrorMessage, Field } from '../ui';

/** Sauvegarde d'une base, et restauration pour les administrateurs. */
export function BackupPanel({ target, isAdmin }: { target: DatabaseTarget; isAdmin: boolean }) {
  const { t } = useTranslation();
  const url = `/connections/${target.connectionId}/mongo`;
  const [gzip, setGzip] = useState(true);
  const [restoring, setRestoring] = useState(false);
  const tools = useQuery({ queryKey: ['mongo-tools', target.connectionId], queryFn: () => api<{ version: string | null }>(`${url}/tools`) });
  if (!tools.data) return <ErrorMessage error={tools.error} />;
  if (!tools.data.version) return <p className="muted">{t('mongo.backup.unavailable')}</p>;
  return (
    <div className="actions">
      {/* Un lien : le navigateur écrit l'archive sur le disque au fil de l'eau. */}
      <a className="button" download href={`/api${url}/backup?${new URLSearchParams({ db: target.database, gzip: gzip ? '1' : '0' })}`}>
        {t('mongo.backup.download')}
      </a>
      <label className="check">
        <input type="checkbox" checked={gzip} onChange={(e) => setGzip(e.target.checked)} /> {t('mongo.backup.gzip')}
      </label>
      {isAdmin && <button onClick={() => setRestoring(true)}>{t('mongo.backup.restore')}</button>}
      {restoring && <RestoreDialog target={target} onClose={() => setRestoring(false)} />}
    </div>
  );
}

function RestoreDialog({ target, onClose }: { target: DatabaseTarget; onClose: () => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [database, setDatabase] = useState(target.database);
  const [replace, setReplace] = useState(false);
  const [confirm, setConfirm] = useState('');
  const restore = useMutation({
    mutationFn: () => {
      const query = new URLSearchParams({ db: database, replace: replace ? '1' : '0', ...(replace ? { confirm } : {}) });
      return upload<MongoRestoreReport>(`/connections/${target.connectionId}/mongo/restore?${query}`, file!);
    },
    // Même en échec, une partie a pu être écrite.
    onSettled: () => Promise.all([
      client.invalidateQueries({ queryKey: ['tree', target.connectionId] }),
      client.invalidateQueries({ queryKey: ['data', target.connectionId] }),
    ]),
  });
  const ready = !!file && !!database && (!replace || confirm === database) && !restore.isPending;
  const report = restore.data;
  return (
    <Modal title={t('mongo.backup.title')} onClose={onClose} onSubmit={() => ready && !report && restore.mutate()}>
      {report ? (
        <p role="status">
          {t('mongo.backup.done', { count: report.collections })} {t('mongo.backup.documents', { count: report.restored })}
          {report.failed > 0 && ` ${t('mongo.backup.failed', { count: report.failed })}`}
        </p>
      ) : (
        <>
          <Field label={t('mongo.backup.file')}>
            <input type="file" required onChange={(e) => { restore.reset(); setFile(e.target.files?.[0] ?? null); }} />
          </Field>
          <Field label={t('mongo.backup.target')}>
            <input required value={database} onChange={(e) => { restore.reset(); setDatabase(e.target.value); }} />
          </Field>
          <label className="check">
            <input type="checkbox" checked={replace} onChange={(e) => { restore.reset(); setReplace(e.target.checked); }} /> {t('mongo.backup.replace')}
          </label>
          {replace && (
            <>
              <p className="muted">{t('mongo.backup.replaceHelp')}</p>
              <Field label={t('admin.confirm', { name: database })}><input autoComplete="off" value={confirm} onChange={(e) => setConfirm(e.target.value)} /></Field>
            </>
          )}
          {restore.isPending && <p role="status">{t('mongo.backup.running')}</p>}
          <ErrorMessage error={restore.error} />
        </>
      )}
      <div className="actions">
        {!report && <button className={replace ? 'danger' : 'primary'} disabled={!ready}>{t('mongo.backup.run')}</button>}
        <button type="button" onClick={onClose}>{t(report ? 'common.close' : 'common.cancel')}</button>
      </div>
    </Modal>
  );
}
