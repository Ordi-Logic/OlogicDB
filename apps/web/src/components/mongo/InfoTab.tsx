import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AdminKind, AdminOp, MongoInfo, MongoStats } from '@ologicdb/shared/model';
import { api } from '../../api';
import { AdminDialog } from '../AdminDialog';
import { params, type ObjectTarget } from '../Tree';
import { ErrorMessage } from '../ui';
import { bytes } from './format';

function Stats({ stats }: { stats: MongoStats }) {
  const { t } = useTranslation();
  const rows: [string, string][] = [
    ['count', stats.count === null ? '—' : stats.count.toLocaleString()],
    ['size', bytes(stats.size)],
    ['avgSize', bytes(stats.avgSize)],
    ['storageSize', bytes(stats.storageSize)],
    ['indexes', String(stats.indexes)],
    ['indexSize', bytes(stats.indexSize)],
  ];
  return (
    <dl className="facts">
      {rows.map(([key, value]) => (
        <div key={key}><dt>{t(`mongo.stats.${key}`)}</dt><dd>{value}</dd></div>
      ))}
    </dl>
  );
}

interface Props {
  target: ObjectTarget;
  canWrite: boolean;
  onChanged: (op: AdminOp) => void;
  onOpenSource: (name: string) => void;
}

export function InfoTab({ target, canWrite, onChanged, onOpenSource }: Props) {
  const { t } = useTranslation();
  const [request, setRequest] = useState<AdminKind | null>(null);
  const query = useQuery({
    queryKey: ['tree', target.connectionId, 'describe', target.database, undefined, target.name, 'info'],
    queryFn: () => api<MongoInfo>(`/connections/${target.connectionId}/mongo/info?${params({ db: target.database, name: target.name })}`),
  });
  const info = query.data;
  const view = target.kind === 'view';
  const kinds: AdminKind[] = view ? ['dropView'] : info?.type === 'timeseries' ? ['truncateTable', 'dropTable'] : ['renameTable', 'truncateTable', 'dropTable'];

  return (
    <div className="info">
      {query.isPending && <p>{t('common.loading')}</p>}
      <ErrorMessage error={query.error} />
      {info && (
        <>
          <p>
            <strong>{t(`mongo.types.${view ? 'view' : info.type === 'timeseries' ? 'timeseries' : 'collection'}`)}</strong>
            {info.capped && <small className="badge">{t('mongo.capped')}</small>}
          </p>
          {info.stats && <Stats stats={info.stats} />}
          {info.viewOn !== undefined && (
            <>
              <h3>{t('mongo.source')}</h3>
              <p><button onClick={() => onOpenSource(info.viewOn!)}>{info.viewOn}</button></p>
              <h3>{t('mongo.pipeline')}</h3>
              <pre>{info.pipeline}</pre>
            </>
          )}
          {info.options !== '{}' && (
            <>
              <h3>{t('mongo.options')}</h3>
              <pre>{info.options}</pre>
            </>
          )}
          {canWrite && (
            <section className="danger-zone">
              <h3>{t('mongo.dangerZone')}</h3>
              <div className="actions">
                {kinds.map((kind) => (
                  <button key={kind} className={kind === 'renameTable' ? undefined : 'danger'} onClick={() => setRequest(kind)}>{t(`admin.ops.${kind}`)}</button>
                ))}
              </div>
            </section>
          )}
        </>
      )}
      {request && (
        <AdminDialog
          context={target}
          request={{ kind: request, name: target.name }}
          onClose={() => setRequest(null)}
          onDone={(op) => {
            setRequest(null);
            onChanged(op);
          }}
        />
      )}
    </div>
  );
}
