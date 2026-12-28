import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isSystemCollection, MONGO_STATS_MAX, SYSTEM_DATABASES, sortCollections, type AdminKind, type AdminOp, type MongoCollectionStats, type MongoStats } from '@ologicdb/shared/model';
import { api } from '../../api';
import { useStored } from '../../useStored';
import { AdminDialog } from '../AdminDialog';
import { BackupPanel } from './BackupPanel';
import { params, type DatabaseTarget, type ObjectTarget } from '../Tree';
import { ErrorMessage } from '../ui';
import { bytes } from './format';

interface Row {
  name: string;
  /** Collection ouverte au clic. */
  open: string;
  type: 'collection' | 'view' | 'timeseries' | 'bucket';
  stats: MongoStats | null;
}

/** Un bucket GridFS occupe une seule ligne, aux tailles cumulées. */
export function toRows(collections: MongoCollectionStats[]): Row[] {
  const byName = new Map(collections.map((c) => [c.name, c]));
  const rows: Row[] = [];
  for (const c of collections) {
    const bucket = c.name.endsWith('.files') && byName.has(`${c.name.slice(0, -6)}.chunks`) ? c.name.slice(0, -6) : null;
    if (c.name.endsWith('.chunks') && byName.has(`${c.name.slice(0, -7)}.files`)) continue;
    if (!bucket) {
      rows.push({ name: c.name, open: c.name, type: c.type as Row['type'], stats: c.stats });
      continue;
    }
    const files = c.stats;
    const chunks = byName.get(`${bucket}.chunks`)!.stats;
    const stats = files && chunks
      ? {
          // Le nombre de documents d'un bucket est celui de ses fichiers.
          count: files.count,
          size: files.size + chunks.size,
          avgSize: files.count ? Math.round((files.size + chunks.size) / files.count) : 0,
          storageSize: files.storageSize + chunks.storageSize,
          indexes: files.indexes + chunks.indexes,
          indexSize: files.indexSize + chunks.indexSize,
        }
      : null;
    rows.push({ name: bucket, open: c.name, type: 'bucket', stats });
  }
  return rows;
}

const COLUMNS = ['count', 'size', 'avgSize', 'indexes', 'indexSize'] as const;
type SortKey = 'name' | (typeof COLUMNS)[number];
const shown = (key: (typeof COLUMNS)[number], value: number | null) =>
  value === null ? '—' : key === 'count' || key === 'indexes' ? value.toLocaleString() : bytes(value);

interface Props {
  target: DatabaseTarget;
  userId: string;
  canWrite: boolean;
  isAdmin: boolean;
  onOpen: (o: ObjectTarget) => void;
  onChanged: (op: AdminOp) => void;
}

export function DatabasePage({ target, userId, canWrite, isAdmin, onOpen, onChanged }: Props) {
  const { t } = useTranslation();
  const [creating, setCreating] = useState<AdminKind | null>(null);
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'name', desc: false });
  const [showSystem] = useStored(`mongo-system:${userId}:${target.connectionId}`, false);
  const query = useQuery({
    queryKey: ['tree', target.connectionId, 'stats', target.database],
    queryFn: () => api<{ collections: MongoCollectionStats[]; truncated: boolean }>(`/connections/${target.connectionId}/mongo/stats?${params({ db: target.database })}`),
  });
  const all = query.data?.collections ?? [];
  let rows = sortCollections(toRows(showSystem ? all : all.filter((c) => !isSystemCollection(c.name))));
  if (sort.key !== 'name') {
    const key = sort.key;
    rows = [...rows].sort((a, b) => (a.stats?.[key] ?? -1) - (b.stats?.[key] ?? -1));
  }
  if (sort.desc) rows = [...rows].reverse();
  const total = (key: (typeof COLUMNS)[number]) => {
    const sum = rows.reduce((n, r) => n + (r.stats?.[key] ?? 0), 0);
    if (key !== 'avgSize') return sum;
    const count = rows.reduce((n, r) => n + (r.stats?.count ?? 0), 0);
    return count ? Math.round(rows.reduce((n, r) => n + (r.stats?.size ?? 0), 0) / count) : 0;
  };
  const header = (key: SortKey) => (
    <th key={key} aria-sort={sort.key === key ? (sort.desc ? 'descending' : 'ascending') : undefined}>
      <button onClick={() => setSort({ key, desc: sort.key === key ? !sort.desc : key !== 'name' })}>
        {t(key === 'name' ? 'connections.name' : `mongo.stats.${key}`)} {sort.key === key ? (sort.desc ? '▼' : '▲') : ''}
      </button>
    </th>
  );

  return (
    <>
      <h2>{target.database}</h2>
      <p className="muted">{target.connectionName}</p>
      {canWrite && (
        <div className="actions">
          <button onClick={() => setCreating('createTable')}>{t('admin.newCollection')}</button>
          <button onClick={() => setCreating('createView')} disabled={!all.length}>{t('admin.newView')}</button>
        </div>
      )}
      {!SYSTEM_DATABASES.includes(target.database) && <BackupPanel target={target} isAdmin={isAdmin} />}
      {creating && (
        <AdminDialog
          context={target}
          request={{ kind: creating, collections: sortCollections(all.filter((c) => !isSystemCollection(c.name))).map((c) => c.name) }}
          onClose={() => setCreating(null)}
          onDone={(op) => {
            setCreating(null);
            onChanged(op);
          }}
        />
      )}
      {query.isPending && <p>{t('common.loading')}</p>}
      <ErrorMessage error={query.error} />
      {query.data?.truncated && <p className="muted">{t('mongo.statsTruncated', { count: MONGO_STATS_MAX })}</p>}
      {query.data && (
        <div className="scroll">
          <table className="sortable">
            <thead><tr>{header('name')}<th>{t('structure.type')}</th>{COLUMNS.map(header)}</tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.name}>
                  <td>
                    <button
                      className="link"
                      onClick={() => onOpen({ ...target, name: r.open, kind: r.type === 'view' ? 'view' : 'collection', bucket: r.type === 'bucket' })}
                    >
                      {r.name}
                    </button>
                  </td>
                  <td>{t(`mongo.types.${r.type}`)}</td>
                  {COLUMNS.map((key) => <td key={key} className="number">{shown(key, r.stats?.[key] ?? null)}</td>)}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">{t('mongo.total')}</th>
                <td>{rows.length}</td>
                {COLUMNS.map((key) => <td key={key} className="number">{shown(key, total(key))}</td>)}
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </>
  );
}
