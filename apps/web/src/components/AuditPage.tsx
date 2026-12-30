import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AUDIT_CATEGORIES, type AuditEntry } from '@ologicdb/shared/model';
import { api } from '../api';
import { useFeature } from '../license';
import { ProNotice } from './ProNotice';
import { ErrorMessage, Tabs } from './ui';

export function AuditPage() {
  const { t, i18n } = useTranslation();
  const fullAudit = useFeature('audit-full');
  // Séparées pour que les connexions des utilisateurs ne noient pas les écritures.
  const [category, setCategory] = useState<(typeof AUDIT_CATEGORIES)[number]>('data');
  const query = useQuery({
    queryKey: ['audit', category],
    queryFn: () => api<AuditEntry[]>(`/audit?category=${category}`),
    staleTime: 0,
  });
  return (
    <>
      <p className="muted">{t('audit.help')}</p>
      {!fullAudit && <ProNotice />}
      <Tabs items={AUDIT_CATEGORIES.map((c) => ({ id: c, label: t(`audit.categories.${c}`) }))} value={category} onChange={setCategory} />
      <ErrorMessage error={query.error} />
      {query.data?.length === 0 && <p className="muted">{t('common.empty')}</p>}
      {!!query.data?.length && (
        <div className="scroll">
          <table>
            <thead>
              <tr>{['date', 'user', 'action', 'connection', 'target', 'detail'].map((k) => <th key={k}>{t(`audit.${k}`)}</th>)}</tr>
            </thead>
            <tbody>
              {query.data.map((e, i) => (
                <tr key={i}>
                  <td>{new Date(e.at).toLocaleString(i18n.language)}</td>
                  <td>{e.username}</td>
                  <td>{t(`audit.actions.${e.action}`)}</td>
                  <td>{e.connection}</td>
                  <td>{e.target}</td>
                  <td>{e.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
