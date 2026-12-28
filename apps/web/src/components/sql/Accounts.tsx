import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AdminOp, DbUser } from '@ologicdb/shared/model';
import { api } from '../../api';
import { AdminDialog, type AdminRequest } from '../AdminDialog';
import { params, type DatabaseTarget } from '../Tree';
import { ErrorMessage } from '../ui';

interface Props {
  /** `database` : la base visée par les droits accordés ou retirés. */
  target: DatabaseTarget;
  onOpen?: () => void;
  onDone: (op: AdminOp) => void;
}

/** Comptes du serveur de base de données et leurs droits. */
export function Accounts({ target, onOpen, onDone }: Props) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const { connectionId, engine, database } = target;
  const [request, setRequest] = useState<AdminRequest | null>(null);
  const users = useQuery({
    queryKey: ['users', connectionId, database],
    queryFn: () => api<DbUser[]>(`/connections/${connectionId}/users?${params({ db: database })}`),
  });
  const open = (next: AdminRequest) => {
    onOpen?.();
    setRequest(next);
  };

  return (
    <>
      <p className="muted">{t('admin.usersHelp', { database })}</p>
      <div className="actions">
        <button onClick={() => open({ kind: 'createUser' })}>{t('admin.newUser')}</button>
      </div>
      <ErrorMessage error={users.error} />
      {users.data && (
        <div className="scroll">
          <table>
            <thead><tr><th>{t('users.username')}</th><th>{t('admin.details')}</th><th /></tr></thead>
            <tbody>
              {users.data.map((u) => {
                const account = { username: u.username, host: u.host };
                const label = u.host ? `${u.username}@${u.host}` : u.username;
                return (
                  <tr key={label}>
                    <td>{label}</td>
                    <td>{u.details}</td>
                    <td className="actions">
                      {(['grant', 'revoke', 'setPassword', 'dropUser'] as const).map((kind) => (
                        <button key={kind} className={kind === 'dropUser' ? 'danger' : undefined} aria-label={`${t(`admin.short.${kind}`)} ${label}`} onClick={() => open({ kind, ...account })}>
                          {t(`admin.short.${kind}`)}
                        </button>
                      ))}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {request && (
        <AdminDialog
          context={{ connectionId, engine, database }}
          request={request}
          onClose={() => setRequest(null)}
          onDone={(op) => {
            setRequest(null);
            void client.invalidateQueries({ queryKey: ['users', connectionId] });
            onDone(op);
          }}
        />
      )}
    </>
  );
}
