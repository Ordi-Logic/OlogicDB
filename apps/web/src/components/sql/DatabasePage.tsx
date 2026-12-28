import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CAPABILITIES, type AdminKind, type AdminOp, type SqlTableStats } from '@ologicdb/shared/model';
import { api } from '../../api';
import { AdminDialog } from '../AdminDialog';
import { bytes } from '../mongo/format';
import { BackupPanel } from './BackupPanel';
import { params, type DatabaseTarget, type ObjectTarget, type Tool } from '../Tree';
import { ErrorMessage, Field } from '../ui';

interface Props {
  target: DatabaseTarget;
  /** Outils que l'utilisateur peut ouvrir sur cette base. */
  tools: Tool[];
  canWrite: boolean;
  isAdmin: boolean;
  onTool: (tool: Tool) => void;
  onOpen: (o: ObjectTarget) => void;
  onChanged: (op: AdminOp) => void;
}

const size = (value: number | null) => (value === null ? '—' : bytes(value));

export function DatabasePage({ target, tools, canWrite, isAdmin, onTool, onOpen, onChanged }: Props) {
  const { t } = useTranslation();
  const { connectionId, database, engine } = target;
  const hasSchemas = CAPABILITIES[engine].schemas;
  const [creating, setCreating] = useState<AdminKind | null>(null);
  /** Vide : tous les schémas. */
  const [filter, setFilter] = useState('');
  const url = `/connections/${connectionId}`;
  const query = useQuery({
    queryKey: ['tree', connectionId, 'tables', database],
    queryFn: () => api<SqlTableStats[]>(`${url}/tables?${params({ db: database })}`),
  });
  // Un schéma encore vide n'a aucune table : la liste vient du serveur.
  const schemas = useQuery({
    queryKey: ['tree', connectionId, 'schemas', database],
    queryFn: () => api<string[]>(`${url}/schemas?${params({ db: database })}`),
    enabled: hasSchemas,
  });
  const fallback = engine === 'mssql' ? 'dbo' : 'public';
  const schema = hasSchemas ? filter || (schemas.data?.includes(fallback) ? fallback : schemas.data?.[0]) : undefined;
  const rows = (query.data ?? []).filter((r) => !filter || r.schema === filter);

  return (
    <>
      <h2>{database}</h2>
      <p className="muted">{target.connectionName}</p>
      <div className="actions">
        {canWrite && (
          <>
            <button onClick={() => setCreating('createTable')}>{t('admin.newTable')}</button>
            <button onClick={() => setCreating('createView')}>{t('admin.newView')}</button>
          </>
        )}
        {tools.map((tool) => <button key={tool} onClick={() => onTool(tool)}>{t(`tools.${tool}`)}</button>)}
      </div>
      <BackupPanel target={target} isAdmin={isAdmin} />
      {hasSchemas && (
        <Field label={t('admin.schema')}>
          <select value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="">{t('server.allSchemas')}</option>
            {schemas.data?.map((s) => <option key={s}>{s}</option>)}
          </select>
        </Field>
      )}
      {creating && (
        <AdminDialog
          context={target}
          request={{ kind: creating, schema }}
          onClose={() => setCreating(null)}
          onDone={(op) => {
            setCreating(null);
            onChanged(op);
          }}
        />
      )}
      {query.isPending && <p>{t('common.loading')}</p>}
      <ErrorMessage error={query.error ?? schemas.error} />
      {query.data && !rows.length && <p className="muted">{t('common.empty')}</p>}
      {!!rows.length && (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>{t('connections.name')}</th>{hasSchemas && <th>{t('admin.schema')}</th>}<th>{t('structure.type')}</th>
                <th>{t('server.rows')}</th><th>{t('server.size')}</th><th>{t('server.indexSize')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={JSON.stringify([r.schema, r.name])}>
                  <td>
                    <button className="link" onClick={() => onOpen({ ...target, schema: r.schema, name: r.name, kind: r.kind })}>{r.name}</button>
                  </td>
                  {hasSchemas && <td>{r.schema}</td>}
                  <td>{t(`server.kinds.${r.kind}`)}</td>
                  <td className="number">{r.rows?.toLocaleString() ?? '—'}</td>
                  <td className="number">{size(r.size)}</td>
                  <td className="number">{size(r.indexSize)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
