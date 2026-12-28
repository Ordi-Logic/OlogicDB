import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AdminKind, AdminOp, MongoDatabaseInfo } from '@ologicdb/shared/model';
import { api } from '../../api';
import { AdminDialog } from '../AdminDialog';
import type { DatabaseTarget } from '../Tree';
import { ErrorMessage } from '../ui';
import { Accounts } from './Accounts';
import { bytes } from './format';
import { Operations, ServerStatus } from './ServerStatus';

interface Props {
  target: DatabaseTarget;
  isAdmin: boolean;
  onOpen: (database: string) => void;
  onChanged: (database: string, op: AdminOp) => void;
  /** Console : une commande `runCommand` dans l'éditeur de requêtes. */
  onConsole: () => void;
  /** L'onglet est à l'écran : le tableau de bord ne relève que dans ce cas. */
  visible: boolean;
}

const SECTIONS = ['databases', 'status', 'operations', 'accounts'] as const;

export function ServerPage({ target, isAdmin, onOpen, onChanged, onConsole, visible }: Props) {
  const { t } = useTranslation();
  const [request, setRequest] = useState<{ kind: AdminKind; database: string } | null>(null);
  const [section, setSection] = useState<(typeof SECTIONS)[number]>('databases');
  const server = `/connections/${target.connectionId}/mongo/server`;
  const query = useQuery({
    queryKey: ['tree', target.connectionId, 'mongo-databases'],
    queryFn: () => api<MongoDatabaseInfo[]>(`/connections/${target.connectionId}/mongo/databases`),
  });

  return (
    <>
      <h2>{target.connectionName}</h2>
      {isAdmin && (
        <div className="actions views">
          {SECTIONS.map((s) => <button key={s} aria-pressed={section === s} onClick={() => setSection(s)}>{t(`mongo.server.sections.${s}`)}</button>)}
          <button onClick={onConsole}>{t('mongo.server.console')}</button>
        </div>
      )}
      {section === 'status' && <ServerStatus url={server} active={visible} />}
      {section === 'operations' && <Operations url={server} />}
      {section === 'accounts' && <Accounts url={server} />}
      {section === 'databases' && (
      <>
      {isAdmin && (
        <div className="actions">
          {/* Une base n'existe pas encore : la base d'authentification sert de contexte. */}
          <button onClick={() => setRequest({ kind: 'createDatabase', database: 'admin' })}>{t('admin.newDatabase')}</button>
        </div>
      )}
      {query.isPending && <p>{t('common.loading')}</p>}
      <ErrorMessage error={query.error} />
      {query.data && (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>{t('connections.name')}</th><th>{t('mongo.stats.size')}</th><th>{t('mongo.collectionCount')}</th>{isAdmin && <th />}
              </tr>
            </thead>
            <tbody>
              {query.data.map((d) => (
                <tr key={d.name}>
                  <td>
                    <button className="link" onClick={() => onOpen(d.name)}>{d.name}</button>
                    {d.system && <small className="badge">{t('mongo.system')}</small>}
                  </td>
                  <td className="number">{bytes(d.size)}</td>
                  <td className="number">{d.collections ?? '—'}</td>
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
            const { database } = request;
            setRequest(null);
            onChanged(database, op);
          }}
        />
      )}
    </>
  );
}
