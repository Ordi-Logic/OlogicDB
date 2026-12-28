import { useMutation, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { AdminOp, MongoExplain, MongoSort } from '@ologicdb/shared/model';
import { api } from '../../api';
import { Modal } from '../Modal';
import type { ObjectTarget } from '../Tree';
import { ErrorMessage } from '../ui';

/** Plan d'exécution du filtre et du tri en cours, et index proposé. */
export function ExplainDialog({ target, filter, sort, canCreate, onClose, onCreated }: {
  target: ObjectTarget; filter: string; sort: MongoSort[]; canCreate: boolean; onClose: () => void; onCreated: () => void;
}) {
  const { t } = useTranslation();
  const url = `/connections/${target.connectionId}`;
  const object = { db: target.database, name: target.name };
  const query = useQuery({
    queryKey: ['mongo-explain', target.connectionId, target.database, target.name, filter, sort],
    queryFn: () => api<MongoExplain>(`${url}/mongo/explain`, 'POST', { ...object, filter, sort }),
    gcTime: 0,
  });
  const create = useMutation({
    mutationFn: (keys: [string, 1 | -1][]) => {
      const op: AdminOp = {
        kind: 'createIndex', name: target.name, unique: false,
        index: keys.map(([field, dir]) => `${field}_${dir}`).join('_'),
        columns: keys.map(([name, dir]) => ({ name, dir: dir === 1 ? 'asc' : 'desc' })),
      };
      return api(`${url}/admin`, 'POST', { db: target.database, op });
    },
    onSuccess: async () => {
      onCreated();
      await query.refetch();
    },
  });
  const plan = query.data;

  return (
    <Modal title={t('mongo.explain')} onClose={onClose} onSubmit={onClose}>
      {query.isPending && <p>{t('common.loading')}</p>}
      <ErrorMessage error={query.error ?? create.error} />
      {plan && (
        <>
          <p className={plan.collectionScan ? 'error' : 'success'} role="status">
            {plan.collectionScan ? t('mongo.collscan') : t('mongo.indexUsed', { index: plan.indexes.join(', ') || plan.stages.join(' → ') })}
          </p>
          <dl className="facts">
            <dt>{t('mongo.returned')}</dt><dd>{plan.returned}</dd>
            <dt>{t('mongo.docsExamined')}</dt><dd>{plan.docsExamined}</dd>
            <dt>{t('mongo.keysExamined')}</dt><dd>{plan.keysExamined}</dd>
            <dt>{t('mongo.memorySort')}</dt><dd>{t(plan.sortInMemory ? 'common.yes' : 'common.no')}</dd>
            <dt>{t('mongo.duration')}</dt><dd>{plan.millis} ms</dd>
          </dl>
          {plan.suggestion && (
            <div className="actions">
              <span>{t('mongo.suggestion')} <code>{plan.suggestion.map(([f, d]) => `${f}: ${d}`).join(', ')}</code></span>
              {canCreate && <button type="button" disabled={create.isPending} onClick={() => create.mutate(plan.suggestion!)}>{t('admin.ops.createIndex')}</button>}
            </div>
          )}
          <details>
            <summary>{t('mongo.plan')}</summary>
            <pre>{plan.plan}</pre>
          </details>
        </>
      )}
      <div className="actions"><button type="button" onClick={onClose}>{t('common.close')}</button></div>
    </Modal>
  );
}
