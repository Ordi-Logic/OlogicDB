import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { ADMIN_SUPPORT, CAPABILITIES, type AdminKind, type AdminOp } from '@ologicdb/shared/model';
import { Icon } from './Icon';
import { AdminDialog, type AdminRequest } from './AdminDialog';
import { useTranslation } from 'react-i18next';
import { DataTab } from './DataTab';
import { AggregateTab } from './mongo/AggregateTab';
import { BucketInfo } from './mongo/BucketInfo';
import { FilesTab } from './mongo/FilesTab';
import { IndexesTab } from './mongo/IndexesTab';
import { SchemaTab } from './mongo/SchemaTab';
import { TrashTab } from './mongo/TrashTab';
import { ValidationTab } from './mongo/ValidationTab';
import { DocumentsTab } from './mongo/DocumentsTab';
import { InfoTab } from './mongo/InfoTab';
import { describeQuery, type ObjectSection, type ObjectTarget } from './Tree';
import { ErrorMessage, Tabs } from './ui';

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
          <Table
            title={t('structure.keys')}
            head={[t('structure.name'), t('structure.type'), t('structure.columns'), t('structure.references')]}
            rows={data.keys.map((k) => [
              k.name,
              t(`keyKinds.${k.kind}`),
              k.columns.join(', '),
              k.refTable ? `${[k.refSchema, k.refTable].filter(Boolean).join('.')} (${k.refColumns?.join(', ')})` : '',
            ])}
          />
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
  userId: string;
  section: ObjectSection;
  onSection: (section: ObjectSection) => void;
  canWrite: boolean;
  onChanged: Changed;
  onOpen: (target: ObjectTarget) => void;
}

export function ObjectPage({ target, userId, section, onSection, canWrite, onChanged, onOpen }: PageProps) {
  const { t } = useTranslation();
  const { documents } = CAPABILITIES[target.engine];
  const bucket = target.bucket ? target.name.slice(0, -6) : null;
  const sections: ObjectSection[] = !documents
    ? ['data', 'structure']
    : bucket !== null ? ['files', 'index', 'info']
    : target.kind === 'view' ? ['data', 'aggregate', 'schema', 'info'] : ['data', 'aggregate', 'index', 'schema', 'validation', 'trash', 'info'];
  /** Filtre demandé par l'onglet Schéma. */
  const [filter, setFilter] = useState<{ text: string }>();
  // Une fois chargés, documents et agrégation restent montés : filtre, page et pipeline survivent aux autres sections.
  const [visited, setVisited] = useState<ReadonlySet<ObjectSection>>(() => new Set([section]));
  if (!visited.has(section)) setVisited(new Set([...visited, section]));
  const names = { files: 'mongo.files.title', data: 'mongo.documents', aggregate: 'mongo.aggregation', index: 'mongo.index', schema: 'mongo.schema', validation: 'mongo.validation', trash: 'mongo.trash.title', info: 'mongo.info', structure: 'views.structure' };
  const label = (s: ObjectSection) => t(documents ? names[s] : `views.${s}`);
  return (
    <>
      <header className="object-head">
        <h2>{bucket ?? target.name}</h2>
        <span className="muted">{[target.connectionName, target.database, target.schema].filter(Boolean).join(' › ')}</span>
        <Tabs segmented items={sections.map((s) => ({ id: s, label: label(s) }))} value={section} onChange={onSection} />
      </header>
      {documents && visited.has('data') && (
        <div className="section" hidden={section !== 'data'}>
          <DocumentsTab target={target} userId={userId} canWrite={canWrite} filter={filter} />
        </div>
      )}
      {documents && visited.has('aggregate') && (
        <div className="section object-body" hidden={section !== 'aggregate'}>
          <AggregateTab target={target} userId={userId} />
        </div>
      )}
      {!documents && section === 'data' && <DataTab target={target} canWrite={canWrite} />}
      {section !== 'data' && section !== 'aggregate' && (
        <div className="object-body">
          {!documents && section === 'structure' && <Structure target={target} canWrite={canWrite} onChanged={onChanged} />}
          {documents && (
            <>
              {bucket !== null && section === 'files' && <FilesTab target={target} bucket={bucket} canWrite={canWrite} />}
              {bucket === null && section === 'index' && <IndexesTab target={target} canWrite={canWrite} onChanged={onChanged} />}
              {bucket !== null && section === 'index' && [target.name, `${bucket}.chunks`].map((name) => (
                <div key={name}>
                  <h3>{name}</h3>
                  <IndexesTab target={{ ...target, name }} canWrite={canWrite} onChanged={onChanged} />
                </div>
              ))}
              {bucket !== null && section === 'info' && <BucketInfo target={target} bucket={bucket} canWrite={canWrite} onChanged={onChanged} />}
              {section === 'schema' && (
                <SchemaTab target={target} onFilter={(text) => { setFilter({ text }); onSection('data'); }} />
              )}
              {section === 'trash' && <TrashTab target={target} canWrite={canWrite} />}
              {section === 'validation' && <ValidationTab target={target} canWrite={canWrite} onChanged={onChanged} />}
              {section === 'info' && bucket === null && (
                <InfoTab
                  target={target}
                  canWrite={canWrite}
                  onChanged={onChanged}
                  onOpenSource={(name) => onOpen({ ...target, name, kind: 'collection' })}
                />
              )}
            </>
          )}
        </div>
      )}
    </>
  );
}
