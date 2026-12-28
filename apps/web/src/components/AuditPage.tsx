import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { AuditEntry } from '@ologicdb/shared/model';
import { api } from '../api';
import { ErrorMessage } from './ui';

export function AuditPage() {
  const { t, i18n } = useTranslation();
  const query = useQuery({ queryKey: ['audit'], queryFn: () => api<AuditEntry[]>('/audit'), staleTime: 0 });
  return (
    <>
      <p className="muted">{t('audit.help')}</p>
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
