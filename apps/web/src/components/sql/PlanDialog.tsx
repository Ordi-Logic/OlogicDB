import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { PlanNode, SqlPlan } from '@ologicdb/shared/model';
import { api } from '../../api';
import { Modal } from '../Modal';
import { ErrorMessage } from '../ui';

const scanned = (nodes: PlanNode[]): string[] =>
  nodes.flatMap((n) => [...(n.fullScan ? [n.table ?? n.operation] : []), ...scanned(n.children)]);

function Steps({ nodes }: { nodes: PlanNode[] }) {
  const { t } = useTranslation();
  return (
    <ul>
      {nodes.map((n, i) => (
        <li key={i}>
          <span className={n.fullScan ? 'error' : undefined}>
            <strong>{n.operation}</strong>
            {n.table && ` ${n.table}`}
          </span>
          <small>
            {[
              n.fullScan && t('plan.fullScanBadge'),
              n.index && t('plan.index', { name: n.index }),
              n.rows !== undefined && t('plan.rows', { value: Math.round(n.rows).toLocaleString() }),
              n.cost !== undefined && t('plan.cost', { value: n.cost.toLocaleString() }),
            ].filter(Boolean).join(' · ')}
          </small>
          {!!n.children.length && <Steps nodes={n.children} />}
        </li>
      ))}
    </ul>
  );
}

/** Plan estimé de l'instruction de l'éditeur. */
export function PlanDialog({ url, database, text, onClose }: { url: string; database: string; text: string; onClose: () => void }) {
  const { t } = useTranslation();
  const query = useQuery({
    queryKey: ['sql-explain', url, database, text],
    queryFn: ({ signal }) => api<SqlPlan>(`${url}/explain`, 'POST', { db: database, text }, signal),
    gcTime: 0,
    retry: false,
  });
  const plan = query.data;
  const scans = plan ? scanned(plan.nodes) : [];
  return (
    <Modal title={t('plan.title')} onClose={onClose} onSubmit={onClose}>
      <p className="muted">{t('plan.estimated')}</p>
      {query.isPending && <p>{t('common.loading')}</p>}
      <ErrorMessage error={query.error} />
      {plan && (
        <>
          {plan.nodes.length ? (
            <>
              <p className={scans.length ? 'error' : 'success'} role="status">
                {scans.length ? t('plan.fullScan', { tables: [...new Set(scans)].join(', ') }) : t('plan.noFullScan')}
              </p>
              <div className="plan"><Steps nodes={plan.nodes} /></div>
            </>
          ) : (
            <p className="muted">{t('plan.empty')}</p>
          )}
          <details>
            <summary>{t('plan.raw')}</summary>
            <pre>{plan.raw}</pre>
          </details>
        </>
      )}
      <div className="actions"><button type="button" onClick={onClose}>{t('common.close')}</button></div>
    </Modal>
  );
}
