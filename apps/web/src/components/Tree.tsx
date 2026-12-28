import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { CAPABILITIES, type ConnectionSummary, type DbObject, type Engine, type ObjectDescription } from '@ologicdb/shared/model';
import { api } from '../api';
import { useStored } from '../useStored';
import { MongoTree, type ActiveObject } from './mongo/MongoTree';
import { Icon, type IconName } from './Icon';
import { ErrorMessage } from './ui';

export interface ObjectTarget {
  connectionId: string;
  connectionName: string;
  engine: Engine;
  database: string;
  schema?: string;
  name: string;
  kind: DbObject['kind'];
  /** Bucket GridFS, désigné par sa collection `.files`. */
  bucket?: boolean;
}

/** `structure` : moteurs SQL ; `aggregate`, `index` et `info` : MongoDB. */
export type ObjectSection = 'files' | 'data' | 'structure' | 'aggregate' | 'index' | 'schema' | 'validation' | 'trash' | 'info';

export interface DatabaseTarget {
  connectionId: string;
  connectionName: string;
  engine: Engine;
  database: string;
}

export const params = (o: Record<string, string | undefined>) =>
  new URLSearchParams(Object.entries(o).filter((e): e is [string, string] => e[1] !== undefined)).toString();

export const describeQuery = (o: ObjectTarget) => ({
  queryKey: ['tree', o.connectionId, 'describe', o.database, o.schema, o.name],
  queryFn: () => api<ObjectDescription>(`/connections/${o.connectionId}/describe?${params({ db: o.database, schema: o.schema, name: o.name })}`),
});

interface NodeProps {
  icon: IconName;
  label: string;
  hint?: string;
  /** Absent pour une feuille. Monté seulement à l'ouverture, ce qui charge à la demande. */
  children?: () => ReactNode;
  onSelect?: () => void;
  /** Le clic sur le nom déplie aussi le nœud, sans jamais le replier. */
  expandOnSelect?: boolean;
  selectLabel?: string;
  actions?: ReactNode;
  /** Dépliage mémorisé par l'appelant. */
  expanded?: [boolean, (open: boolean) => void];
}

function Node({ icon, label, hint, children, onSelect, expandOnSelect, selectLabel, actions, expanded }: NodeProps) {
  const { t } = useTranslation();
  const local = useState(false);
  const [open, setOpen] = expanded ?? local;
  return (
    <li>
      <div className="node">
        {children ? (
          <button className="toggle" aria-expanded={open} aria-label={t(open ? 'tree.collapse' : 'tree.expand', { name: label })} onClick={() => setOpen(!open)}>
            <Icon name={open ? 'chevronDown' : 'chevronRight'} />
          </button>
        ) : (
          <span className="toggle" />
        )}
        <button
          className="node-label"
          title={selectLabel ?? label}
          onClick={() => {
            if (!onSelect) return setOpen(!open);
            if (expandOnSelect) setOpen(true);
            onSelect();
          }}
        >
          <Icon name={icon} />
          <span>{label}</span>
        </button>
        {hint && <small>{hint}</small>}
        {actions}
      </div>
      {open && children && <ul>{children()}</ul>}
    </li>
  );
}

function Loaded<T>({ queryKey, queryFn, render }: { queryKey: unknown[]; queryFn: () => Promise<T[]>; render: (item: T) => ReactNode }) {
  const { t } = useTranslation();
  const query = useQuery({ queryKey, queryFn });
  if (query.isPending) return <li className="muted">{t('common.loading')}</li>;
  if (query.error) return <li><ErrorMessage error={query.error} /></li>;
  if (!query.data.length) return <li className="muted">{t('common.empty')}</li>;
  return <>{query.data.map(render)}</>;
}

function ObjectParts({ target, documents }: { target: ObjectTarget; documents: boolean }) {
  const { t } = useTranslation();
  const query = useQuery(describeQuery(target));
  if (query.isPending) return <li className="muted">{t('common.loading')}</li>;
  if (query.error) return <li><ErrorMessage error={query.error} /></li>;
  const { columns, indexes, keys } = query.data;
  return (
    <>
      <Node icon="columns" label={`${t(documents ? 'tree.fields' : 'tree.columns')} (${columns.length})`}>
        {() => columns.map((c) => <Node key={c.name} icon={c.primaryKey ? 'key' : 'dot'} label={c.name} hint={c.type} />)}
      </Node>
      <Node icon="index" label={`${t('tree.indexes')} (${indexes.length})`}>
        {() => indexes.map((i) => <Node key={i.name} icon="dot" label={i.name} hint={i.columns.join(', ')} />)}
      </Node>
      {!documents && (
        <Node icon="link" label={`${t('tree.keys')} (${keys.length})`}>
          {() => keys.map((k) => <Node key={k.name} icon="dot" label={k.name} hint={t(`keyKinds.${k.kind}`)} />)}
        </Node>
      )}
    </>
  );
}

interface TreeProps {
  connections: ConnectionSummary[];
  userId: string;
  active: ActiveObject | null;
  onOpen: (o: ObjectTarget, section?: ObjectSection) => void;
  onTool: (tool: Tool, target: DatabaseTarget) => void;
  /** Page du serveur (`database` vide) ou d'une base. */
  onPage: (target: DatabaseTarget) => void;
  /** L'utilisateur peut modifier la structure. */
  canWrite: boolean;
}
export type Tool = 'query' | 'builder' | 'diagram' | 'compare' | 'admin';

/** Outils proposés sur une base ; le diagramme et la comparaison ne concernent que les bases SQL. */
export const tools = (engine: Engine, canQuery: boolean, canWrite: boolean): Tool[] =>
  (['query', 'builder', 'diagram', 'compare', 'admin'] as const).filter((tool) =>
    tool === 'query' ? canQuery : tool === 'admin' ? canWrite : tool === 'builder' || !CAPABILITIES[engine].documents,
  );

export function Tree({ connections, userId, active, onOpen, onTool, onPage, canWrite }: TreeProps) {
  const { t } = useTranslation();
  const [opened, setOpened] = useStored<Record<string, boolean>>(`tree:${userId}`, {});
  const toolsFor = (c: ConnectionSummary) => tools(c.engine, c.canQuery, canWrite);

  function objects(c: ConnectionSummary, database: string, schema?: string) {
    return (
      <Loaded
        queryKey={['tree', c.id, 'objects', database, schema]}
        queryFn={() => api<DbObject[]>(`/connections/${c.id}/objects?${params({ db: database, schema })}`)}
        render={(o) => {
          const target = { connectionId: c.id, connectionName: c.name, engine: c.engine, database, schema, name: o.name, kind: o.kind };
          return (
            <Node
              key={o.name}
              icon={o.kind === 'view' ? 'view' : o.kind === 'collection' ? 'braces' : 'table'}
              label={o.name}
              hint={o.kind === 'view' ? t('tree.view') : undefined}
              onSelect={() => onOpen(target)}
              selectLabel={t('tree.open', { name: o.name })}
            >
              {() => <ObjectParts target={target} documents={CAPABILITIES[c.engine].documents} />}
            </Node>
          );
        }}
      />
    );
  }

  return (
    <ul className="tree">
      {connections.map((c) => (
        <Node
          key={c.id}
          icon="connections"
          label={c.name}
          hint={c.engine}
          expanded={[!!opened[c.id], (open) => setOpened((current) => ({ ...current, [c.id]: open }))]}
          // SQLite n'a pas de serveur : sa connexion mène à la page de son unique base.
          onSelect={() => onPage({ connectionId: c.id, connectionName: c.name, engine: c.engine, database: c.engine === 'sqlite' ? 'main' : '' })}
          expandOnSelect
        >
          {() => c.engine === 'mongodb' ? (
            <MongoTree connection={c} userId={userId} active={active} onOpen={onOpen} onTool={onTool} onPage={onPage} tools={toolsFor(c)} />
          ) : (
            <Loaded
              queryKey={['tree', c.id, 'databases']}
              queryFn={() => api<string[]>(`/connections/${c.id}/databases`)}
              render={(database) => (
                <Node
                  key={database}
                  icon="database"
                  label={database}
                  onSelect={() => onPage({ connectionId: c.id, connectionName: c.name, engine: c.engine, database })}
                  expandOnSelect
                  actions={toolsFor(c).map((tool) => (
                      <button
                        key={tool}
                        className="node-action"
                        title={t(`tools.${tool}`)}
                        aria-label={`${t(`tools.${tool}`)} ${database}`}
                        onClick={() => onTool(tool, { connectionId: c.id, connectionName: c.name, engine: c.engine, database })}
                      >
                        <Icon name={tool} />
                      </button>
                    ))}
                >
                  {() =>
                    CAPABILITIES[c.engine].schemas ? (
                      <Loaded
                        queryKey={['tree', c.id, 'schemas', database]}
                        queryFn={() => api<string[]>(`/connections/${c.id}/schemas?${params({ db: database })}`)}
                        render={(schema) => (
                          <Node key={schema} icon="folder" label={schema}>
                            {() => objects(c, database, schema)}
                          </Node>
                        )}
                      />
                    ) : (
                      objects(c, database)
                    )
                  }
                </Node>
              )}
            />
          )}
        </Node>
      ))}
    </ul>
  );
}
