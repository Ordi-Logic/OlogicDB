import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AdminKind, AdminOp, SqlDatabaseInfo, SqlServerInfo, SqlSession } from '@ologicdb/shared/model';
import { api } from '../../api';
import { AdminDialog } from '../AdminDialog';
import { bytes } from '../mongo/format';
import type { DatabaseTarget } from '../Tree';
import { ErrorMessage, Field, Tabs } from '../ui';
import { Accounts } from './Accounts';

interface Props {
  target: DatabaseTarget;
  isAdmin: boolean;
  onOpen: (database: string) => void;
  onChanged: (database: string, op: AdminOp) => void;
}

const SECTIONS = ['databases', 'info', 'sessions', 'accounts'] as const;
/** Base depuis laquelle créer une autre base. */
const MAINTENANCE: Partial<Record<DatabaseTarget['engine'], string>> = { postgres: 'postgres', mssql: 'master', oracle: 'SYSTEM' };

export function ServerPage({ target, isAdmin, onOpen, onChanged }: Props) {
  const { t } = useTranslation();
  const [section, setSection] = useState<(typeof SECTIONS)[number]>('databases');
  const [request, setRequest] = useState<{ kind: AdminKind; database: string } | null>(null);
  const [chosen, setChosen] = useState('');
  const url = `/connections/${target.connectionId}/server`;
  const query = useQuery({
    queryKey: ['tree', target.connectionId, 'server-databases'],
    queryFn: () => api<SqlDatabaseInfo[]>(`${url}/databases`),
  });
  // Les droits d'un compte portent sur une base : par défaut, la première qui n'est pas au système.
  const databases = query.data ?? [];
  const database = databases.some((d) => d.name === chosen) ? chosen : (databases.find((d) => !d.system) ?? databases[0])?.name;

  return (
    <>
      <h2>{target.connectionName}</h2>
      {isAdmin && (
        <div className="actions">
          <Tabs items={SECTIONS.map((s) => ({ id: s, label: t(`server.sections.${s}`) }))} value={section} onChange={setSection} />
        </div>
      )}
      {section === 'info' && <Info url={url} />}
      {section === 'sessions' && <Sessions url={url} engine={target.engine} />}
      {section === 'accounts' && (
        <>
          <ErrorMessage error={query.error} />
          {database !== undefined && (
            <>
              <Field label={t('server.rightsOn')}>
                <select value={database} onChange={(e) => setChosen(e.target.value)}>
                  {databases.map((d) => <option key={d.name}>{d.name}</option>)}
                </select>
              </Field>
              <Accounts target={{ ...target, database }} onDone={(op) => onChanged(database, op)} />
            </>
          )}
        </>
      )}
      {section === 'databases' && (
        <>
          {isAdmin && (
            <div className="actions">
              <button onClick={() => setRequest({ kind: 'createDatabase', database: MAINTENANCE[target.engine] ?? 'mysql' })}>{t('admin.newDatabase')}</button>
            </div>
          )}
          {query.isPending && <p>{t('common.loading')}</p>}
          <ErrorMessage error={query.error} />
          {query.data && (
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>{t('connections.name')}</th><th>{t('server.size')}</th><th>{t('server.tableCount')}</th>{isAdmin && <th />}
                  </tr>
                </thead>
                <tbody>
                  {query.data.map((d) => (
                    <tr key={d.name}>
                      <td>
                        <button className="link" onClick={() => onOpen(d.name)}>{d.name}</button>
                        {d.system && <small className="badge">{t('server.system')}</small>}
                      </td>
                      <td className="number">{d.size === null ? '—' : bytes(d.size)}</td>
                      <td className="number">{d.tables ?? '—'}</td>
                      {isAdmin && (
                        <td>
                          {!d.system && (
                            <button className="danger" aria-label={`${t('admin.ops.dropDatabase')} ${d.name}`} onClick={() => setRequest({ kind: 'dropDatabase', database: d.name })}>
                              {t('common.delete')}
                            </button>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      {request && (
        <AdminDialog
          context={{ connectionId: target.connectionId, engine: target.engine, database: request.database }}
          request={{ kind: request.kind }}
          onClose={() => setRequest(null)}
          onDone={(op) => {
            setRequest(null);
            onChanged(request.database, op);
          }}
        />
      )}
    </>
  );
}

function Info({ url }: { url: string }) {
  const { t } = useTranslation();
  const query = useQuery({ queryKey: ['server', url, 'info'], queryFn: () => api<SqlServerInfo>(`${url}/info`), gcTime: 0 });
  const info = query.data;
  if (!info) return query.error ? <ErrorMessage error={query.error} /> : <p>{t('common.loading')}</p>;
  const uptime = info.uptime === null
    ? null
    : `${Math.floor(info.uptime / 86400)} ${t('server.days')} ${new Date((info.uptime % 86400) * 1000).toISOString().slice(11, 19)}`;
  const facts = {
    version: info.version,
    edition: info.edition,
    host: info.host,
    uptime,
    connections: info.connections === null ? null : `${info.connections} / ${info.maxConnections ?? '—'}`,
  };
  return (
    <dl className="facts">
      {Object.entries(facts).map(([key, value]) => (
        <div key={key}>
          <dt>{t(`server.info.${key}`)}</dt>
          <dd>{value ?? '—'}</dd>
        </div>
      ))}
    </dl>
  );
}

function Sessions({ url, engine }: { url: string; engine: DatabaseTarget['engine'] }) {
  const { t } = useTranslation();
  const query = useQuery({ queryKey: ['server', url, 'sessions'], queryFn: () => api<SqlSession[]>(`${url}/sessions`), gcTime: 0 });
  const kill = useMutation({ mutationFn: (id: string) => api(`${url}/kill`, 'POST', { id }), onSettled: () => query.refetch() });
  // SQL Server ne sait pas interrompre la seule requête : la session est fermée.
  const confirm = engine === 'mssql' ? 'server.confirmKillSession' : 'server.confirmKill';
  return (
    <>
      <div className="actions"><button onClick={() => void query.refetch()} disabled={query.isFetching}>{t('common.refresh')}</button></div>
      <ErrorMessage error={query.error ?? kill.error} />
      {query.data && !query.data.length && <p className="muted">{t('server.noSession')}</p>}
      {!!query.data?.length && (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>ID</th><th>{t('users.username')}</th><th>{t('server.database')}</th><th>{t('server.client')}</th>
                <th>{t('server.status')}</th><th>{t('server.duration')}</th><th>{t('server.query')}</th><th />
              </tr>
            </thead>
            <tbody>
              {query.data.map((s) => (
                <tr key={s.id}>
                  <td>{s.id}</td><td>{s.user}</td><td>{s.database}</td><td>{s.client}</td><td>{s.status}</td>
                  <td className="number">{s.seconds} s</td>
                  <td><code title={s.query}>{s.query.slice(0, 80)}</code></td>
                  <td>
                    <button className="danger" aria-label={`${t('server.kill')} ${s.id}`} onClick={() => window.confirm(t(confirm, { id: s.id })) && kill.mutate(s.id)}>
                      {t('server.kill')}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
