import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AdminOp, MongoInfo } from '@ologicdb/shared/model';
import { api } from '../../api';
import { Modal } from '../Modal';
import { params, type ObjectTarget } from '../Tree';
import { ErrorMessage, Field } from '../ui';
import { bytes } from './format';

/** Statistiques, morceaux orphelins, compactage et suppression d'un bucket. */
export function BucketInfo({ target, bucket, canWrite, onChanged }: { target: ObjectTarget; bucket: string; canWrite: boolean; onChanged: (op: AdminOp) => void }) {
  const { t } = useTranslation();
  const url = `/connections/${target.connectionId}`;
  const parts = [`${bucket}.files`, `${bucket}.chunks`];
  const infos = useQuery({
    queryKey: ['tree', target.connectionId, 'describe', target.database, undefined, `${bucket}.files`, 'bucket'],
    queryFn: () => Promise.all(parts.map((name) => api<MongoInfo>(`${url}/mongo/info?${params({ db: target.database, name })}`))),
  });
  const orphans = useMutation({
    mutationFn: (remove: boolean) => api<{ count: number }>(`${url}/mongo/gridfs/orphans`, 'POST', { db: target.database, name: bucket, remove }),
  });
  const compact = useMutation({
    mutationFn: async () => {
      let freed = 0;
      for (const name of parts) freed += (await api<{ freed: number }>(`${url}/mongo/compact`, 'POST', { db: target.database, name })).freed;
      return freed;
    },
    onSuccess: () => infos.refetch(),
  });
  const [dropping, setDropping] = useState(false);
  const [confirm, setConfirm] = useState('');
  const drop = useMutation({
    mutationFn: async () => {
      for (const name of parts) {
        const op: AdminOp = { kind: 'dropTable', name };
        await api(`${url}/admin`, 'POST', { db: target.database, op, confirm: name });
      }
    },
    onSuccess: () => {
      // Les morceaux d'abord disparus, puis l'onglet du bucket.
      onChanged({ kind: 'dropTable', name: `${bucket}.chunks` });
      onChanged({ kind: 'dropTable', name: `${bucket}.files` });
    },
  });

  return (
    <div className="info">
      <ErrorMessage error={infos.error} />
      {infos.data && (
        <table>
          <thead><tr><th>{t('structure.name')}</th><th>{t('mongo.stats.count')}</th><th>{t('mongo.stats.size')}</th><th>{t('mongo.stats.storageSize')}</th><th>{t('mongo.stats.indexSize')}</th></tr></thead>
          <tbody>
            {infos.data.map((info, i) => (
              <tr key={parts[i]}>
                <td>{parts[i]}</td>
                <td className="number">{info.stats?.count ?? '—'}</td>
                {(['size', 'storageSize', 'indexSize'] as const).map((key) => <td key={key} className="number">{info.stats ? bytes(info.stats[key]) : '—'}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {canWrite && (
        <>
          <div className="actions">
            <button disabled={orphans.isPending} onClick={() => orphans.mutate(false)}>{t('mongo.files.findOrphans')}</button>
            {orphans.data && <span role="status">{t(orphans.variables ? 'mongo.files.orphansRemoved' : 'mongo.files.orphans', { count: orphans.data.count })}</span>}
            {orphans.data && !orphans.variables && orphans.data.count > 0 && <button className="danger" onClick={() => orphans.mutate(true)}>{t('mongo.files.removeOrphans')}</button>}
          </div>
          <section className="danger-zone">
            <h3>{t('mongo.dangerZone')}</h3>
            <div className="actions">
              <button disabled={compact.isPending} onClick={() => window.confirm(t('mongo.confirmCompact')) && compact.mutate()}>{t('mongo.compact')}</button>
              <button className="danger" onClick={() => setDropping(true)}>{t('mongo.files.dropBucket')}</button>
            </div>
            {compact.data !== undefined && <p className="success" role="status">{t('mongo.compacted', { size: bytes(compact.data) })}</p>}
          </section>
        </>
      )}
      <ErrorMessage error={orphans.error ?? compact.error} />
      {dropping && (
        <Modal title={t('mongo.files.dropBucket')} onClose={() => setDropping(false)} onSubmit={() => confirm === bucket && drop.mutate()}>
          <Field label={t('admin.confirm', { name: bucket })}><input autoComplete="off" value={confirm} onChange={(e) => setConfirm(e.target.value)} /></Field>
          <ErrorMessage error={drop.error} />
          <div className="actions">
            <button className="danger" disabled={confirm !== bucket || drop.isPending}>{t('common.delete')}</button>
            <button type="button" onClick={() => setDropping(false)}>{t('common.cancel')}</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
