import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ADMIN_SUPPORT, CAPABILITIES, type AdminKind, type AdminOp, type DbObject, type DbUser } from '@ologicdb/shared/model';
import { api } from '../api';
import { AdminDialog, type AdminRequest } from './AdminDialog';
import { params, type DatabaseTarget } from './Tree';
import { ErrorMessage, Field } from './ui';

export function AdminTab({ target, isAdmin, onChanged }: { target: DatabaseTarget; isAdmin: boolean; onChanged: (op: AdminOp) => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const { connectionId, engine, database } = target;
  const { schemas: hasSchemas, documents } = CAPABILITIES[engine];
  const supports = (kind: AdminKind) => ADMIN_SUPPORT[engine].includes(kind);
  const [request, setRequest] = useState<AdminRequest | null>(null);
  const [done, setDone] = useState(false);
  const [chosen, setChosen] = useState('');

  const url = `/connections/${connectionId}`;
  const schemas = useQuery({
    queryKey: ['tree', connectionId, 'schemas', database],
    queryFn: () => api<string[]>(`${url}/schemas?${params({ db: database })}`),
    enabled: hasSchemas,
  });
  const fallback = engine === 'mssql' ? 'dbo' : 'public';
  const schema = hasSchemas ? chosen || (schemas.data?.includes(fallback) ? fallback : schemas.data?.[0]) : undefined;
  const objects = useQuery({
    queryKey: ['tree', connectionId, 'objects', database, undefined],
    queryFn: () => api<DbObject[]>(`${url}/objects?${params({ db: database })}`),
    enabled: documents,
  });
  const users = useQuery({
    queryKey: ['users', connectionId, database],
    queryFn: () => api<DbUser[]>(`${url}/users?${params({ db: database })}`),
    enabled: isAdmin && supports('createUser'),
  });

  const open = (next: AdminRequest) => {
    setDone(false);
    setRequest(next);
  };
  const action = (kind: AdminKind, label: string, extra: Partial<AdminRequest> = {}, danger = false) =>
    supports(kind) && (
      <button className={danger ? 'danger' : undefined} onClick={() => open({ kind, ...extra })}>{label}</button>
    );

  return (
    <>
      <h2>{t('admin.title', { database })}</h2>
      <p className="muted">{target.connectionName}</p>
      {done && <p className="success" role="status">{t('admin.done')}</p>}

      <section>
        <h3>{t(documents ? 'admin.collectionsViews' : 'admin.tablesViews')}</h3>
        {hasSchemas && (
          <Field label={t('admin.schema')}>
            <select value={schema ?? ''} onChange={(e) => setChosen(e.target.value)}>
              {schemas.data?.map((s) => <option key={s}>{s}</option>)}
            </select>
          </Field>
        )}
        <ErrorMessage error={schemas.error} />
        <div className="actions">
          {action('createTable', t(documents ? 'admin.newCollection' : 'admin.newTable'), { schema })}
          {action('createView', t('admin.newView'), { schema, collections: objects.data?.filter((o) => o.kind === 'collection').map((o) => o.name) })}
        </div>
      </section>

      {isAdmin && supports('createDatabase') && (
        <section>
          <h3>{t('admin.databases')}</h3>
          <div className="actions">
            {action('createDatabase', t('admin.newDatabase'))}
            {action('dropDatabase', t('admin.ops.dropDatabase'), {}, true)}
          </div>
        </section>
      )}

      {isAdmin && supports('createUser') && (
        <section>
          <h3>{t('admin.users')}</h3>
          <p className="muted">{t('admin.usersHelp', { database })}</p>
          <div className="actions">{action('createUser', t('admin.newUser'))}</div>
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
        </section>
      )}

      {request && (
        <AdminDialog
          context={{ connectionId, engine, database }}
          request={request}
          onClose={() => setRequest(null)}
          onDone={(op) => {
            setRequest(null);
            setDone(true);
            void client.invalidateQueries({ queryKey: ['users', connectionId] });
            onChanged(op);
          }}
        />
      )}
    </>
  );
}
