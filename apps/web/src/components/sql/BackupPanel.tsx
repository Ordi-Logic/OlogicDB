import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { BackupSupport, Engine } from '@ologicdb/shared/model';
import { api, upload } from '../../api';
import { Modal } from '../Modal';
import type { DatabaseTarget } from '../Tree';
import { ErrorMessage, Field } from '../ui';

/** Sauvegarde d'une base SQL, et restauration pour les administrateurs. */
export function BackupPanel({ target, isAdmin }: { target: DatabaseTarget; isAdmin: boolean }) {
  const { t } = useTranslation();
  const url = `/connections/${target.connectionId}/sql`;
  const [dialog, setDialog] = useState<'backup' | 'restore' | null>(null);
  const support = useQuery({ queryKey: ['backup-support', target.connectionId], queryFn: () => api<BackupSupport>(`${url}/backup/support`) });
  if (!support.data) return <ErrorMessage error={support.error} />;
  const { mode } = support.data;
  if (!mode) return <p className="muted">{t('backup.unavailable')}</p>;
  // Les sauvegardes sur le serveur SQL écrivent sur son disque : aux administrateurs seulement.
  if (mode === 'server' && !isAdmin) return null;
  return (
    <div className="actions">
      {mode === 'file' ? (
        // Un lien : le navigateur écrit le fichier sur le disque au fil de l'eau.
        <a className="button" download href={`/api${url}/backup?${new URLSearchParams({ db: target.database })}`}>{t('backup.download')}</a>
      ) : (
        <button onClick={() => setDialog('backup')}>{t(target.engine === 'oracle' ? 'backup.serverOracle' : 'backup.server')}</button>
      )}
      {isAdmin && <button onClick={() => setDialog('restore')}>{t('backup.restore')}</button>}
      {dialog && <BackupDialog target={target} kind={dialog} server={mode === 'server'} onClose={() => setDialog(null)} />}
    </div>
  );
}

const help: Partial<Record<Engine, string>> = {
  postgres: 'backup.help.postgres', mysql: 'backup.help.mysql', mariadb: 'backup.help.mysql', sqlite: 'backup.help.sqlite', mssql: 'backup.help.mssql', oracle: 'backup.help.oracle',
};

function BackupDialog({ target, kind, server, onClose }: { target: DatabaseTarget; kind: 'backup' | 'restore'; server: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const url = `/connections/${target.connectionId}/sql`;
  const restoring = kind === 'restore';
  const [file, setFile] = useState<File | null>(null);
  const [path, setPath] = useState('');
  const [database, setDatabase] = useState(target.database);
  const [replace, setReplace] = useState(false);
  const [confirm, setConfirm] = useState('');
  const run = useMutation({
    mutationFn: () => {
      if (!server) {
        const query = new URLSearchParams({ db: database, replace: replace ? '1' : '0', ...(replace ? { confirm } : {}) });
        return upload(`${url}/restore?${query}`, file!);
      }
      return restoring
        ? api(`${url}/server-restore`, 'POST', { db: database, path, replace, ...(replace ? { confirm } : {}) })
        : api(`${url}/server-backup`, 'POST', { db: database, path });
    },
    // Même en échec, une partie a pu être écrite.
    onSettled: () => (restoring
      ? Promise.all(['tree', 'data'].map((key) => client.invalidateQueries({ queryKey: [key, target.connectionId] })))
      : undefined),
  });
  const ready = !!database && (server ? !!path : !!file) && (!replace || confirm === database) && !run.isPending;
  const change = <T,>(set: (value: T) => void) => (value: T) => {
    run.reset();
    set(value);
  };
  return (
    <Modal title={t(restoring ? 'backup.restore' : target.engine === 'oracle' ? 'backup.serverOracle' : 'backup.server')} onClose={onClose} onSubmit={() => ready && !run.isSuccess && run.mutate()}>
      {run.isSuccess ? (
        <p role="status">{t(restoring ? 'backup.restored' : 'backup.saved')}</p>
      ) : (
        <>
          {server ? (
            <Field label={t(target.engine === 'oracle' ? 'backup.directoryPath' : 'backup.path')}>
              <input required value={path} placeholder={target.engine === 'oracle' ? 'DATA_PUMP_DIR:base.dmp' : '/var/opt/mssql/data/base.bak'} onChange={(e) => change(setPath)(e.target.value)} />
            </Field>
          ) : (
            <Field label={t('backup.file')}>
              <input type="file" required onChange={(e) => change(setFile)(e.target.files?.[0] ?? null)} />
            </Field>
          )}
          {restoring && (
            <>
              {/* SQLite n'a qu'une base : le fichier de la connexion. */}
              {target.engine !== 'sqlite' && (
                <Field label={t('backup.target')}>
                  <input required value={database} onChange={(e) => change(setDatabase)(e.target.value)} />
                </Field>
              )}
              <label className="check">
                <input type="checkbox" checked={replace} onChange={(e) => change(setReplace)(e.target.checked)} /> {t('backup.replace')}
              </label>
              <p className="muted">{t(help[target.engine]!)}</p>
              {replace && (
                <Field label={t('admin.confirm', { name: database })}><input autoComplete="off" value={confirm} onChange={(e) => setConfirm(e.target.value)} /></Field>
              )}
            </>
          )}
          {run.isPending && <p role="status">{t('backup.running')}</p>}
          <ErrorMessage error={run.error} />
        </>
      )}
      <div className="actions">
        {!run.isSuccess && <button className={replace ? 'danger' : 'primary'} disabled={!ready}>{t(restoring ? 'backup.run' : 'backup.start')}</button>}
        <button type="button" onClick={onClose}>{t(run.isSuccess ? 'common.close' : 'common.cancel')}</button>
      </div>
    </Modal>
  );
}
