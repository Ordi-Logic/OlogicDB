import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ConnectionSummary, Engine, SchemaComparison } from '@ologicdb/shared/model';
import { api } from '../../api';
import { params, type DatabaseTarget } from '../Tree';
import { ErrorMessage, Field } from '../ui';

interface Side {
  connectionId: string;
  database: string;
}

const family = (engine: Engine) => (engine === 'mariadb' ? 'mysql' : engine);

function SidePicker({ title, side, connections, onChange }: {
  title: string; side: Side; connections: ConnectionSummary[]; onChange: (side: Side) => void;
}) {
  const { t } = useTranslation();
  const databases = useQuery({
    queryKey: ['tree', side.connectionId, 'databases'],
    queryFn: () => api<string[]>(`/connections/${side.connectionId}/databases`),
  });
  return (
    <fieldset>
      <legend>{title}</legend>
      <Field label={t('compare.connection')}>
        <select value={side.connectionId} onChange={(e) => onChange({ connectionId: e.target.value, database: '' })}>
          {connections.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </Field>
      <Field label={t('compare.database')}>
        <select value={side.database} onChange={(e) => onChange({ ...side, database: e.target.value })}>
          <option value="">—</option>
          {databases.data?.map((d) => <option key={d}>{d}</option>)}
        </select>
      </Field>
      <ErrorMessage error={databases.error} />
    </fieldset>
  );
}

export function CompareTab({ target, connections, onOpenScript }: {
  target: DatabaseTarget;
  connections: ConnectionSummary[];
  onOpenScript: (target: DatabaseTarget, script: string) => void;
}) {
  const { t } = useTranslation();
  const comparable = connections.filter((c) => family(c.engine) === family(target.engine));
  // La base d'où l'on vient est celle qu'on veut mettre à niveau : la cible.
  const [source, setSource] = useState<Side>({ connectionId: target.connectionId, database: '' });
  const [destination, setDestination] = useState<Side>({ connectionId: target.connectionId, database: target.database });
  const compare = useMutation({
    mutationFn: async (sides: { source: Side; destination: Side }) => ({
      ...sides,
      result: await api<SchemaComparison>(`/compare?${params({
        source: sides.source.connectionId, sourceDb: sides.source.database,
        target: sides.destination.connectionId, targetDb: sides.destination.database,
      })}`),
    }),
  });
  const change = (set: (side: Side) => void) => (side: Side) => {
    compare.reset();
    set(side);
  };
  const result = compare.data?.result;
  // Le script s'applique à la cible de la comparaison affichée.
  const destinationConnection = connections.find((c) => c.id === compare.data?.destination.connectionId);

  return (
    <div className="compare">
      <div className="compare-sides">
        <SidePicker title={t('compare.source')} side={source} connections={comparable} onChange={change(setSource)} />
        <SidePicker title={t('compare.target')} side={destination} connections={comparable} onChange={change(setDestination)} />
      </div>
      <div className="actions">
        <button className="primary" disabled={!source.database || !destination.database || compare.isPending} onClick={() => compare.mutate({ source, destination })}>
          {t('compare.run')}
        </button>
        <button onClick={() => { compare.reset(); setSource(destination); setDestination(source); }}>{t('compare.swap')}</button>
      </div>
      <p className="muted">{t('compare.limits')}</p>
      {compare.isPending && <p>{t('common.loading')}</p>}
      <ErrorMessage error={compare.error} />
      {result && (
        <>
          {result.truncated && <p className="error">{t('compare.truncated')}</p>}
          {!result.differences.length && <p className="success" role="status">{t('compare.identical')}</p>}
          {!!result.differences.length && (
            <>
              <p role="status">{t('compare.count', { count: result.differences.length })}</p>
              <div className="scroll">
                <table>
                  <thead>
                    <tr>{['status', 'kind', 'object', 'source', 'target'].map((k) => <th key={k}>{t(`compare.columns.${k}`)}</th>)}</tr>
                  </thead>
                  <tbody>
                    {result.differences.map((d, i) => (
                      <tr key={i}>
                        <td>{t(`compare.status.${d.status}`)}</td>
                        <td>{t(`compare.kinds.${d.kind}`)}</td>
                        <td>{[d.schema, d.table].filter(Boolean).join('.')}{d.name && ` · ${d.name}`}</td>
                        <td><code>{d.source}</code></td>
                        <td><code>{d.target}</code></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {destinationConnection?.canQuery && (
                <div className="actions">
                  <button
                    onClick={() => onOpenScript({
                      connectionId: destinationConnection.id, connectionName: destinationConnection.name,
                      engine: destinationConnection.engine, database: compare.data!.destination.database,
                    }, result.script)}
                  >
                    {t('compare.openScript')}
                  </button>
                </div>
              )}
              <details open={!destinationConnection?.canQuery}>
                <summary>{t('compare.script')}</summary>
                <pre>{result.script}</pre>
              </details>
            </>
          )}
        </>
      )}
    </div>
  );
}
