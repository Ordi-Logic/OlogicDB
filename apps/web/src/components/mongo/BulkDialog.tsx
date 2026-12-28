import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BULK_OPS, CONVERT_TYPES, type BulkChange, type BulkOp, type MongoAffected, type MongoField, type MongoJob } from '@ologicdb/shared/model';
import { api } from '../../api';
import { Modal } from '../Modal';
import { ErrorMessage, Field } from '../ui';

const WITH_VALUE: BulkOp[] = ['set', 'default', 'inc', 'push', 'pull'];
const WITH_TARGET: BulkOp[] = ['rename', 'copy'];

/** `filter` : tous les documents qui y répondent ; `keys` : la sélection. */
export type BulkTarget = { filter?: string; keys?: ({ _id: string } | null)[] };

/** Modification ou suppression en lot : aperçu, puis tâche de fond suivie jusqu'à la fin. */
export function BulkDialog({ url, object, name, remove, selection, fields, trashed, onClose, onDone }: {
  url: string; object: object; name: string; remove: boolean; selection: BulkTarget; fields: MongoField[];
  onClose: () => void; onDone: () => void;
  /** Les documents supprimés iront dans la corbeille. */
  trashed?: boolean;
}) {
  const { t } = useTranslation();
  const [change, setChange] = useState<BulkChange>({ op: 'set', field: '', type: 'string', value: '' });
  const [confirm, setConfirm] = useState('');
  const [jobId, setJobId] = useState<string | null>(null);
  const patch = (p: Partial<BulkChange>) => {
    setChange({ ...change, ...p });
    preview.reset();
  };
  const sent = () =>
    remove ? undefined : {
      op: change.op,
      field: change.field,
      ...(WITH_TARGET.includes(change.op) ? { to: change.to } : {}),
      ...(WITH_VALUE.includes(change.op) ? { value: change.value } : {}),
      ...(change.op === 'convert' ? { type: change.type } : {}),
    };
  const body = () => ({ ...object, ...selection, change: sent() });
  const preview = useMutation({ mutationFn: () => api<MongoAffected>(`${url}/affected`, 'POST', body()) });
  const start = useMutation({
    mutationFn: () => api<MongoJob>(`${url}/jobs`, 'POST', { ...body(), expected: preview.data!.count, confirm }),
    onSuccess: (job) => setJobId(job.id),
  });
  const job = useQuery({
    queryKey: ['mongo-job', jobId],
    queryFn: () => api<MongoJob>(`${url}/jobs/${jobId}`),
    enabled: !!jobId,
    refetchInterval: (query) => (query.state.data && query.state.data.state !== 'running' ? false : 500),
  });
  const state = job.data?.state;
  const finished = !!state && state !== 'running';
  useEffect(() => {
    if (finished) onDone();
  }, [finished]);

  // Sans rien à saisir, l'aperçu s'affiche directement.
  useEffect(() => {
    if (remove) preview.mutate();
  }, []);

  const everything = remove && !selection.keys && !selection.filter?.trim();
  const ready = !!preview.data && preview.data.count > 0 && (!everything || confirm === name);

  return (
    <Modal
      title={t(remove ? 'mongo.deleteByFilter' : 'mongo.bulkEdit')}
      onClose={onClose}
      onSubmit={() => {
        if (!preview.data) preview.mutate();
        else if (ready && !jobId) start.mutate();
      }}
    >
      {remove && trashed && <p className="muted">{t('mongo.trash.moved')}</p>}
      {!remove && !jobId && (
        <>
          <Field label={t('mongo.operation')}>
            <select value={change.op} onChange={(e) => patch({ op: e.target.value as BulkOp })}>
              {BULK_OPS.map((op) => <option key={op} value={op}>{t(`mongo.bulk.${op}`)}</option>)}
            </select>
          </Field>
          <datalist id="bulk-fields">{fields.map((f) => <option key={f.path} value={f.path} />)}</datalist>
          <Field label={t('mongo.field')}><input required list="bulk-fields" value={change.field} onChange={(e) => patch({ field: e.target.value })} /></Field>
          {WITH_TARGET.includes(change.op) && (
            <Field label={t('mongo.targetField')}><input required value={change.to ?? ''} onChange={(e) => patch({ to: e.target.value })} /></Field>
          )}
          {WITH_VALUE.includes(change.op) && (
            <Field label={t('mongo.newValue')} help={t('mongo.valueHelp')}>
              <textarea className="document" rows={3} spellCheck={false} required value={change.value} onChange={(e) => patch({ value: e.target.value })} />
            </Field>
          )}
          {change.op === 'convert' && (
            <Field label={t('mongo.targetType')}>
              <select value={change.type} onChange={(e) => patch({ type: e.target.value as BulkChange['type'] })}>
                {CONVERT_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
              </select>
            </Field>
          )}
        </>
      )}

      {everything && <p className="error" role="alert">{t('mongo.emptyFilter')}</p>}
      {preview.data && !jobId && (
        <>
          <p role="status">{t('mongo.affected', { count: preview.data.count })}</p>
          {preview.data.samples.length > 0 && (
            <details>
              <summary>{t('mongo.samples')}</summary>
              <pre>{preview.data.samples.join('\n')}</pre>
            </details>
          )}
          {everything && <Field label={t('admin.confirm', { name })}><input autoComplete="off" value={confirm} onChange={(e) => setConfirm(e.target.value)} /></Field>}
        </>
      )}
      {job.data && (
        <div role="status">
          <progress max={Math.max(job.data.total, 1)} value={job.data.done} />
          <p>{t(`mongo.job.${job.data.state}`, { done: job.data.done, total: job.data.total })}</p>
          {job.data.error && <p className="error">{job.data.error}</p>}
        </div>
      )}
      <ErrorMessage error={preview.error ?? start.error ?? job.error} />

      <div className="actions">
        {!jobId && !preview.data && <button key="preview" className="primary" disabled={preview.isPending}>{t('admin.preview')}</button>}
        {!jobId && preview.data && <button key="run" className={remove ? 'danger' : 'primary'} disabled={!ready || start.isPending}>{t('admin.execute')}</button>}
        {state === 'running' && <button type="button" onClick={() => void api(`${url}/jobs/${jobId}`, 'DELETE')}>{t('query.cancel')}</button>}
        <button type="button" onClick={onClose}>{t('common.close')}</button>
      </div>
    </Modal>
  );
}
