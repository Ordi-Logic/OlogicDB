import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ConnectionSummary, ReportSpec, SavedReport } from '@ologicdb/shared/model';
import { api } from '../../api';
import { Modal } from '../Modal';
import { ErrorMessage } from '../ui';
import { ReportWizard } from './ReportWizard';
import { newSpec } from './spec';

export function ReportsPage({ connections }: { connections: ConnectionSummary[] }) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const reports = useQuery({ queryKey: ['reports'], queryFn: () => api<SavedReport[]>('/reports') });
  const [open, setOpen] = useState<{ key: number; initial: SavedReport | ReportSpec } | null>(null);
  const [deleting, setDeleting] = useState<SavedReport | null>(null);
  const remove = useMutation({
    mutationFn: (id: string) => api(`/reports/${id}`, 'DELETE'),
    onSuccess: () => {
      setDeleting(null);
      void client.invalidateQueries({ queryKey: ['reports'] });
    },
  });
  const show = (initial: SavedReport | ReportSpec) => setOpen({ key: Date.now(), initial });

  if (open) return <ReportWizard key={open.key} initial={open.initial} connections={connections} onClose={() => setOpen(null)} />;

  return (
    <>
      <h2>{t('nav.reports')}</h2>
      <p className="muted">{t('reports.help')}</p>
      <div className="actions">
        <button className="primary" onClick={() => show(newSpec())}>{t('reports.new')}</button>
      </div>
      <ErrorMessage error={reports.error} />
      {reports.data && !reports.data.length && <p className="muted">{t('reports.none')}</p>}
      {!!reports.data?.length && (
        <div className="scroll">
          <table>
            <thead>
              <tr><th>{t('reports.name')}</th><th>{t('reports.sources')}</th><th>{t('reports.updated')}</th><th /></tr>
            </thead>
            <tbody>
              {reports.data.map((r) => (
                <tr key={r.id}>
                  <td><button className="link" onClick={() => show(r)}>{r.name}</button></td>
                  <td>{r.spec.sources.map((s) => s.name).join(', ')}</td>
                  <td>{new Date(r.updatedAt).toLocaleString(i18n.language)}</td>
                  <td className="actions"><button className="danger" aria-label={`${t('common.delete')} ${r.name}`} onClick={() => setDeleting(r)}>{t('common.delete')}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {deleting && (
        <Modal title={t('reports.deleteTitle', { name: deleting.name })} onClose={() => setDeleting(null)} onSubmit={() => remove.mutate(deleting.id)}>
          <ErrorMessage error={remove.error} />
          <div className="actions">
            <button className="danger" disabled={remove.isPending}>{t('common.delete')}</button>
            <button type="button" onClick={() => setDeleting(null)}>{t('common.cancel')}</button>
          </div>
        </Modal>
      )}
    </>
  );
}
