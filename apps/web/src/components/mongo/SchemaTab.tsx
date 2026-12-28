import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MongoSchema, MongoValueCount } from '@ologicdb/shared/model';
import { api } from '../../api';
import { params, type ObjectTarget } from '../Tree';
import { ErrorMessage } from '../ui';

/** Valeurs d'un champ, des plus fréquentes aux plus rares ; en choisir une ouvre les documents filtrés. */
function Values({ target, field, onFilter }: { target: ObjectTarget; field: string; onFilter: (filter: string) => void }) {
  const { t } = useTranslation();
  const query = useQuery({
    queryKey: ['data', target.connectionId, target.database, undefined, target.name, 'values', field],
    queryFn: () => api<MongoValueCount[]>(`/connections/${target.connectionId}/mongo/values?${params({ db: target.database, name: target.name })}&field=${encodeURIComponent(field)}`),
  });
  const filterOn = (text: string) => {
    const value = JSON.parse(text) as unknown;
    // Un sous-document doit être pris comme une valeur, pas comme des opérateurs.
    const condition = value && typeof value === 'object' && !Array.isArray(value) && !Object.keys(value)[0]?.startsWith('$') ? { $eq: value } : value;
    onFilter(JSON.stringify({ [field]: condition }, null, 2));
  };
  return (
    <>
      {query.isPending && <p>{t('common.loading')}</p>}
      <ErrorMessage error={query.error} />
      <ul className="values">
        {query.data?.map((v) => (
          <li key={v.value}>
            <button onClick={() => filterOn(v.value)}>{v.value}</button>
            <span className="muted">{v.count}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

const percent = (part: number, total: number) => (total ? Math.round((part / total) * 100) : 0);

export function SchemaTab({ target, onFilter }: { target: ObjectTarget; onFilter: (filter: string) => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState<string | null>(null);
  const query = useQuery({
    queryKey: ['data', target.connectionId, target.database, undefined, target.name, 'schema'],
    queryFn: () => api<MongoSchema>(`/connections/${target.connectionId}/mongo/schema?${params({ db: target.database, name: target.name })}`),
  });
  const schema = query.data;
  return (
    <div className="info">
      <div className="actions">
        <button onClick={() => void query.refetch()} disabled={query.isFetching}>{t('mongo.analyse')}</button>
        {schema && <span className="muted">{t('mongo.sampled', { count: schema.sampled })}</span>}
      </div>
      {query.isPending && <p>{t('common.loading')}</p>}
      <ErrorMessage error={query.error} />
      {schema && (
        <table>
          <thead><tr><th>{t('mongo.field')}</th><th>{t('mongo.fieldTypes')}</th><th>{t('mongo.presence')}</th><th /></tr></thead>
          <tbody>
            {schema.fields.map((f) => {
              const total = f.types.reduce((sum, [, n]) => sum + n, 0);
              return (
                <tr key={f.path}>
                  <td>{f.path}</td>
                  <td>{f.types.map(([type, n]) => `${type} ${percent(n, total)} %`).join(' · ')}</td>
                  <td><meter min={0} max={schema.sampled} value={f.present} /> {percent(f.present, schema.sampled)} %</td>
                  <td>
                    <button aria-expanded={open === f.path} onClick={() => setOpen(open === f.path ? null : f.path)}>{`${t('mongo.values')} ${f.path}`}</button>
                    {open === f.path && <Values target={target} field={f.path} onFilter={onFilter} />}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
