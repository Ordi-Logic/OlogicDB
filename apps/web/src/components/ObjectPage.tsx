import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { DataTab } from './DataTab';
import { describeQuery, type ObjectTarget } from './Tree';
import { ErrorMessage } from './ui';

function Table({ title, head, rows }: { title: string; head: string[]; rows: ReactNode[][] }) {
  const { t } = useTranslation();
  return (
    <section>
      <h3>{title}</h3>
      {rows.length ? (
        <div className="scroll">
          <table>
            <thead><tr>{head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
            <tbody>
              {rows.map((row, i) => (
                <tr key={i}>{row.map((cell, j) => <td key={j}>{cell}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted">{t('common.empty')}</p>
      )}
    </section>
  );
}

function Structure({ target }: { target: ObjectTarget }) {
  const { t } = useTranslation();
  const query = useQuery(describeQuery(target));
  const yesNo = (v: boolean) => t(v ? 'common.yes' : 'common.no');
  const data = query.data;
  return (
    <>
      {query.isPending && <p>{t('common.loading')}</p>}
      <ErrorMessage error={query.error} />
      {data && (
        <>
          {data.sampled !== undefined && <p className="muted">{t('structure.sampled', { count: data.sampled })}</p>}
          <Table
            title={t('structure.columns')}
            head={['name', 'type', 'nullable', 'default', 'primary'].map((k) => t(`structure.${k}`))}
            rows={data.columns.map((c) => [c.name, <code>{c.type}</code>, yesNo(c.nullable), c.default, c.primaryKey ? '🔑' : ''])}
          />
          <Table
            title={t('structure.indexes')}
            head={[t('structure.name'), t('structure.columns'), t('structure.unique')]}
            rows={data.indexes.map((i) => [i.name, i.columns.join(', '), yesNo(i.unique)])}
          />
          {data.sampled === undefined && (
            <Table
              title={t('structure.keys')}
              head={[t('structure.name'), t('structure.type'), t('structure.columns'), t('structure.references')]}
              rows={data.keys.map((k) => [
                k.name,
                t(`keyKinds.${k.kind}`),
                k.columns.join(', '),
                k.refTable ? `${k.refTable} (${k.refColumns?.join(', ')})` : '',
              ])}
            />
          )}
        </>
      )}
    </>
  );
}

export function ObjectPage({ target, canWrite }: { target: ObjectTarget; canWrite: boolean }) {
  const { t } = useTranslation();
  const [view, setView] = useState<'data' | 'structure'>('data');
  return (
    <>
      <h2>{target.name}</h2>
      <p className="muted">{[target.connectionName, target.database, target.schema].filter(Boolean).join(' › ')}</p>
      <div className="actions views">
        {(['data', 'structure'] as const).map((v) => (
          <button key={v} aria-pressed={view === v} onClick={() => setView(v)}>{t(`views.${v}`)}</button>
        ))}
      </div>
      {view === 'data' ? <DataTab target={target} canWrite={canWrite} /> : <Structure target={target} />}
    </>
  );
}
