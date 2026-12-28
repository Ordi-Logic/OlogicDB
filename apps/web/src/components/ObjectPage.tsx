import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { ADMIN_SUPPORT, CAPABILITIES, type AdminKind, type AdminOp } from '@ologicdb/shared/model';
import { Icon } from './Icon';
import { AdminDialog, type AdminRequest } from './AdminDialog';
import { useTranslation } from 'react-i18next';
import { DataTab } from './DataTab';
import { describeQuery, type ObjectSection, type ObjectTarget } from './Tree';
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

type Changed = (op: AdminOp) => void;

function Structure({ target, canWrite, onChanged }: { target: ObjectTarget; canWrite: boolean; onChanged: Changed }) {
  const { t } = useTranslation();
  const query = useQuery(describeQuery(target));
  const [request, setRequest] = useState<AdminRequest | null>(null);
  const { documents } = CAPABILITIES[target.engine];
  const view = target.kind === 'view';
  const supports = (kind: AdminKind) => canWrite && ADMIN_SUPPORT[target.engine].includes(kind) && (!view || kind === 'dropView');
  const object = { schema: target.schema, name: target.name };
  const action = (kind: AdminKind, extra: Partial<AdminRequest> = {}, danger = false, about = '') =>
    supports(kind) && (
      <button
        key={kind}
        className={danger ? 'danger' : undefined}
        aria-label={about ? `${t(`admin.short.${kind}`)} ${about}` : undefined}
        onClick={() => setRequest({ kind, ...object, ...extra })}
      >
        {t(about ? `admin.short.${kind}` : `admin.ops.${kind}`)}
      </button>
    );
  const columnActions = canWrite && !view && ADMIN_SUPPORT[target.engine].includes('dropColumn');
  const yesNo = (v: boolean) => t(v ? 'common.yes' : 'common.no');
  const data = query.data;
  return (
    <>
      {query.isPending && <p>{t('common.loading')}</p>}
      <ErrorMessage error={query.error} />
      {data && (
        <>
          <div className="actions">
            {action('addColumn')}
            {action('createIndex', { fields: data.columns.map((c) => c.name) })}
            {action('renameTable')}
            {action('truncateTable', {}, true)}
            {view ? action('dropView', {}, true) : action('dropTable', {}, true)}
          </div>
          {data.sampled !== undefined && <p className="muted">{t('structure.sampled', { count: data.sampled })}</p>}
          <Table
            title={t('structure.columns')}
            head={[...['name', 'type', 'nullable', 'default', 'primary'].map((k) => t(`structure.${k}`)), ...(columnActions ? [''] : [])]}
            rows={data.columns.map((c) => [
              c.name, <code>{c.type}</code>, yesNo(c.nullable), c.default, c.primaryKey ? <Icon name="key" /> : '',
              ...(columnActions
                ? [
                    <span className="actions">
                      {action('alterColumn', { current: c }, false, c.name)}
                      {action('renameColumn', { column: c.name }, false, c.name)}
                      {action('dropColumn', { column: c.name }, true, c.name)}
                    </span>,
                  ]
                : []),
            ])}
          />
          <Table
            title={t('structure.indexes')}
            head={[t('structure.name'), t('structure.columns'), t('structure.unique'), ...(supports('dropIndex') ? [''] : [])]}
            rows={data.indexes.map((i) => [
              i.name, i.columns.join(', '), yesNo(i.unique),
              ...(supports('dropIndex') ? [!i.primary && action('dropIndex', { index: i.name }, true, i.name)] : []),
            ])}
          />
          {!documents && (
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
      {request && (
        <AdminDialog
          context={target}
          request={request}
          onClose={() => setRequest(null)}
          onDone={(op) => {
            setRequest(null);
            onChanged(op);
          }}
        />
      )}
    </>
  );
}

interface PageProps {
  target: ObjectTarget;
  section: ObjectSection;
  onSection: (section: ObjectSection) => void;
  canWrite: boolean;
  onChanged: Changed;
}

export function ObjectPage({ target, section: view, onSection: setView, canWrite, onChanged }: PageProps) {
  const { t } = useTranslation();
  const { documents } = CAPABILITIES[target.engine];
  return (
    <>
      <h2>{target.name}</h2>
      <p className="muted">{[target.connectionName, target.database, target.schema].filter(Boolean).join(' › ')}</p>
      <div className="actions views">
        {(['data', 'structure'] as const).map((v) => (
          <button key={v} aria-pressed={view === v} onClick={() => setView(v)}>{t(documents && v === 'data' ? 'mongo.documents' : `views.${v}`)}</button>
        ))}
      </div>
      {view === 'data' ? <DataTab target={target} canWrite={canWrite} /> : <Structure target={target} canWrite={canWrite} onChanged={onChanged} />}
    </>
  );
}
