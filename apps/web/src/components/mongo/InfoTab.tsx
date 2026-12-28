import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AdminKind, AdminOp, MongoCollectionList, MongoField, MongoInfo, MongoStats } from '@ologicdb/shared/model';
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

const CodeEditor = lazy(() => import('../CodeEditor'));

/** Source et pipeline d'une vue, modifiables avec le même éditeur que l'agrégation. */
function ViewEditor({ target, info, canWrite, onOpenSource }: { target: ObjectTarget; info: MongoInfo; canWrite: boolean; onOpenSource: (name: string) => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [source, setSource] = useState(info.viewOn!);
  const [pipeline, setPipeline] = useState(info.pipeline ?? '[]');
  const editor = useRef<{ text: () => string; setValue: (v: string) => void } | null>(null);
  const collections = useQuery({
    queryKey: ['tree', target.connectionId, 'mongo', target.database],
    queryFn: () => api<MongoCollectionList>(`/connections/${target.connectionId}/mongo/collections?${params({ db: target.database })}`),
  });
  const save = useMutation({
    mutationFn: () => {
      const op: AdminOp = { kind: 'updateView', name: target.name, source, definition: pipeline };
      return api(`/connections/${target.connectionId}/admin`, 'POST', { db: target.database, op });
    },
    onSuccess: async () => {
      for (const scope of ['tree', 'data']) await client.invalidateQueries({ queryKey: [scope, target.connectionId] });
    },
  });
  return (
    <>
      <h3>{t('mongo.source')}</h3>
      <div className="actions">
        {canWrite && (
          <select aria-label={t('mongo.source')} value={source} onChange={(e) => setSource(e.target.value)}>
            {[...new Set([source, ...(collections.data?.collections ?? []).map((c) => c.name)])]
              .filter((n) => n !== target.name && !n.startsWith('system.'))
              .map((n) => <option key={n}>{n}</option>)}
          </select>
        )}
        <button onClick={() => onOpenSource(source)}>{t('tree.open', { name: source })}</button>
      </div>
      <h3>{t('mongo.pipeline')}</h3>
      {canWrite ? (
        <>
          <Suspense fallback={<p>{t('common.loading')}</p>}>
            <CodeEditor initial={pipeline} language="json" tables={[]} label={t('mongo.pipeline')} onChange={setPipeline} onRun={() => save.mutate()} handle={editor} />
          </Suspense>
          <div className="actions">
            <button className="primary" disabled={save.isPending} onClick={() => save.mutate()}>{t('common.save')}</button>
            {save.isSuccess && <span className="success" role="status">{t('common.saved')}</span>}
          </div>
          <ErrorMessage error={save.error} />
        </>
      ) : (
        <pre>{info.pipeline}</pre>
      )}
    </>
  );
}

/** Champs d'un échantillon de documents, avec les types rencontrés. */
function Fields({ target }: { target: ObjectTarget }) {
  const { t } = useTranslation();
  const query = useQuery({
    queryKey: ['tree', target.connectionId, 'describe', target.database, undefined, target.name, 'fields'],
    queryFn: () => api<MongoField[]>(`/connections/${target.connectionId}/mongo/fields?${params({ db: target.database, name: target.name })}`),
  });
  if (!query.data?.length) return <ErrorMessage error={query.error} />;
  return (
    <>
      <h3>{t('mongo.sampledFields')}</h3>
      <div className="scroll">
        <table>
          <thead><tr><th>{t('mongo.field')}</th><th>{t('structure.type')}</th></tr></thead>
          <tbody>{query.data.map((f) => <tr key={f.path}><td>{f.path}</td><td><code>{f.types.join(' | ')}</code></td></tr>)}</tbody>
        </table>
      </div>
    </>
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
  const compact = useMutation({
    mutationFn: () => api<{ freed: number }>(`/connections/${target.connectionId}/mongo/compact`, 'POST', { db: target.database, name: target.name }),
    onSuccess: () => query.refetch(),
  });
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
          {info.viewOn !== undefined && <ViewEditor target={target} info={info} canWrite={canWrite} onOpenSource={onOpenSource} />}
          {info.options !== '{}' && (
            <>
              <h3>{t('mongo.options')}</h3>
              <pre>{info.options}</pre>
            </>
          )}
          <Fields target={target} />
          {canWrite && (
            <section className="danger-zone">
              <h3>{t('mongo.dangerZone')}</h3>
              <div className="actions">
                {kinds.map((kind) => (
                  <button key={kind} className={kind === 'renameTable' ? undefined : 'danger'} onClick={() => setRequest(kind)}>{t(`admin.ops.${kind}`)}</button>
                ))}
                {!view && (
                  <button disabled={compact.isPending} onClick={() => window.confirm(t('mongo.confirmCompact')) && compact.mutate()}>{t('mongo.compact')}</button>
                )}
              </div>
              {compact.data && <p className="success" role="status">{t('mongo.compacted', { size: bytes(compact.data.freed) })}</p>}
              <ErrorMessage error={compact.error} />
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
