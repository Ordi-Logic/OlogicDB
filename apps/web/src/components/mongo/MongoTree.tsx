import { useQueries, useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ancestorsOf, filterTree, groupCollections, isSystemCollection, matches, sortCollections,
  type CollectionNode, type ConnectionSummary, type MongoCollectionList, type TreeItem,
} from '@ologicdb/shared/model';
import { api } from '../../api';
import { useStored } from '../../useStored';
import { Icon, type IconName } from '../Icon';
import { params, type DatabaseTarget, type ObjectSection, type ObjectTarget, type Tool } from '../Tree';
import { ErrorMessage } from '../ui';

/** Élément ouvert dans l'onglet courant, à mettre en surbrillance. */
export interface ActiveObject {
  connectionId: string;
  database: string;
  name: string;
  section: ObjectSection;
  bucket?: boolean;
}

/** Au plus quatre listes de collections à la fois : le filtre les demande pour toutes les bases. */
const MAX_PARALLEL = 4;
let running = 0;
const waiting: (() => void)[] = [];
async function limited<T>(task: () => Promise<T>): Promise<T> {
  if (running >= MAX_PARALLEL) await new Promise<void>((resolve) => waiting.push(resolve));
  else running++;
  try {
    return await task();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

const collectionsQuery = (connectionId: string, database: string) => ({
  queryKey: ['tree', connectionId, 'mongo', database],
  queryFn: () => limited(() => api<MongoCollectionList>(`/connections/${connectionId}/mongo/collections?${params({ db: database })}`)),
});

const build = ({ collections }: MongoCollectionList, showSystem: boolean): TreeItem[] =>
  groupCollections(sortCollections(showSystem ? collections : collections.filter((c) => !isSystemCollection(c.name))));

interface ItemProps {
  icon: IconName;
  kind?: 'database' | 'collection' | 'view' | 'bucket' | 'timeseries';
  label: string;
  title?: string;
  badge?: string;
  active?: boolean;
  open?: boolean;
  onToggle?: () => void;
  /** Sans lui, le nom déplie comme le chevron. */
  onSelect?: () => void;
  actions?: ReactNode;
  children?: ReactNode;
}

function Item({ icon, kind, label, title, badge, active, open, onToggle, onSelect, actions, children }: ItemProps) {
  const { t } = useTranslation();
  return (
    <li>
      <div className={active ? 'node active' : 'node'}>
        {onToggle ? (
          <button className="toggle" aria-expanded={open} aria-label={t(open ? 'tree.collapse' : 'tree.expand', { name: label })} onClick={onToggle}>
            <Icon name={open ? 'chevronDown' : 'chevronRight'} />
          </button>
        ) : (
          <span className="toggle" />
        )}
        <button className={kind ? `node-label kind-${kind}` : 'node-label'} title={title ?? label} aria-current={active ? 'true' : undefined} onClick={onSelect ?? onToggle}>
          <Icon name={icon} />
          <span>{label}</span>
        </button>
        {badge && <small className="badge">{badge}</small>}
        {actions}
      </div>
      {open && children && <ul>{children}</ul>}
    </li>
  );
}

interface Expansion {
  isOpen(path: string[], byDefault: boolean): boolean;
  toggle(path: string[], byDefault: boolean): void;
  open(paths: string[][]): void;
}

interface Context {
  connection: ConnectionSummary;
  onPage: (target: DatabaseTarget) => void;
  onOpen: (o: ObjectTarget, section?: ObjectSection) => void;
  active: ActiveObject | null;
  expansion: Expansion;
}

/** Une collection ou une vue, avec ses sous-éléments et les vues posées sur elle. */
function Collection({ node, database, ctx }: { node: CollectionNode; database: string; ctx: Context }) {
  const { t } = useTranslation();
  const { connection, onOpen, active, expansion } = ctx;
  const view = node.type === 'view';
  const current = active?.database === database && active.name === node.name;
  const path = [database, node.name];
  const open = expansion.isOpen(path, current);
  const target: ObjectTarget = {
    connectionId: connection.id, connectionName: connection.name, engine: connection.engine,
    database, name: node.name, kind: view ? 'view' : 'collection',
  };
  const kind = view ? 'view' : node.type === 'timeseries' ? 'timeseries' : 'collection';
  const part = (section: ObjectSection, icon: IconName, label: string) => (
    <Item icon={icon} label={label} active={current && !active.bucket && active.section === section} onSelect={() => onOpen(target, section)} />
  );
  return (
    <Item
      icon={view ? 'view' : kind === 'timeseries' ? 'clock' : 'table'}
      kind={kind}
      label={node.name}
      title={[t('tree.open', { name: node.name }), view && t('tree.view'), kind === 'timeseries' && t('mongo.timeseries')].filter(Boolean).join(' · ')}
      badge={node.capped ? t('mongo.capped') : undefined}
      active={current && !open}
      open={open}
      onToggle={() => expansion.toggle(path, current)}
      onSelect={() => onOpen(target)}
    >
      {part('data', 'braces', t('mongo.documents'))}
      {part('aggregate', 'pipeline', t('mongo.aggregation'))}
      {!view && part('index', 'index', t('mongo.index'))}
      {part('schema', 'columns', t('mongo.schema'))}
      {!view && kind !== 'timeseries' && part('validation', 'authentication', t('mongo.validation'))}
      {!view && part('trash', 'trash', t('mongo.trash.title'))}
      {part('info', 'info', t('mongo.info'))}
      {node.views.length > 0 && (
        <Item
          icon="view"
          kind="view"
          label={t('mongo.viewsCount', { total: node.views.length })}
          open={expansion.isOpen([...path, 'views'], false)}
          onToggle={() => expansion.toggle([...path, 'views'], false)}
        >
          {node.views.map((v) => <Collection key={v.name} node={v} database={database} ctx={ctx} />)}
        </Item>
      )}
    </Item>
  );
}

function Bucket({ name, database, ctx }: { name: string; database: string; ctx: Context }) {
  const { t } = useTranslation();
  const { connection, onOpen, active, expansion } = ctx;
  const parts = [`${name}.files`, `${name}.chunks`];
  const current = active?.database === database && parts.includes(active.name);
  const target: ObjectTarget = { connectionId: connection.id, connectionName: connection.name, engine: connection.engine, database, name: parts[0]!, kind: 'collection', bucket: true };
  const part = (section: ObjectSection, icon: IconName, label: string) => (
    <Item icon={icon} label={label} active={current && !!active.bucket && active.section === section} onSelect={() => onOpen(target, section)} />
  );
  const path = [database, name, 'bucket'];
  const open = expansion.isOpen(path, current);
  const node = (collection: string): CollectionNode => ({ kind: 'collection', name: collection, type: 'collection', views: [] });
  return (
    <Item
      icon="folder"
      kind="bucket"
      label={name}
      badge="GridFS"
      active={current && !open}
      open={open}
      onToggle={() => expansion.toggle(path, current)}
      onSelect={() => onOpen(target)}
      title={t('tree.open', { name })}
    >
      {part('files', 'folder', t('mongo.files.title'))}
      {parts.map((p) => <Collection key={p} node={node(p)} database={database} ctx={ctx} />)}
      {part('index', 'index', t('mongo.index'))}
      {part('info', 'info', t('mongo.info'))}
    </Item>
  );
}

function Database({ name, filter, showSystem, actions, ctx }: { name: string; filter: string; showSystem: boolean; actions: ReactNode; ctx: Context }) {
  const { t } = useTranslation();
  const { active, expansion, connection, onPage } = ctx;
  const current = active?.database === name;
  const open = expansion.isOpen([name], current);
  const query = useQuery({ ...collectionsQuery(ctx.connection.id, name), enabled: open });
  const items = query.data && build(query.data, showSystem);
  // Une base dont le nom correspond montre tout son contenu.
  const shown = items && filter && !matches(name, filter) ? filterTree(items, filter) : items;

  // Déplie une fois les parents de l'élément qui vient de devenir actif : ensuite, le choix reste à l'utilisateur.
  const revealed = useRef('');
  useEffect(() => {
    if (!current || !items) return;
    if (revealed.current === active.name) return;
    const above = ancestorsOf(items, active.name);
    if (!above) return;
    revealed.current = active.name;
    const bucket = items.some((i) => i.kind === 'bucket' && i.name === above[0] && active.name.startsWith(`${i.name}.`));
    expansion.open(bucket ? [[name, above[0]!, 'bucket']] : above.flatMap((a) => [[name, a], [name, a, 'views']]));
  }, [current, active?.name, items]);
  useEffect(() => {
    if (!current) revealed.current = '';
  }, [current]);

  return (
    <Item
      icon="database"
      kind="database"
      label={name}
      title={t('tree.open', { name })}
      active={current && !open}
      open={open}
      onToggle={() => expansion.toggle([name], current)}
      onSelect={() => onPage({ connectionId: connection.id, connectionName: connection.name, engine: connection.engine, database: name })}
      actions={actions}
    >
      {query.isPending && <li className="muted">{t('common.loading')}</li>}
      {query.error && <li><ErrorMessage error={query.error} /></li>}
      {query.data?.restricted && <li className="muted wrap">{t('mongo.restricted')}</li>}
      {shown && !shown.length && <li className="muted">{t('common.empty')}</li>}
      {shown?.map((item) =>
        item.kind === 'bucket' ? (
          <Bucket key={`bucket ${item.name}`} name={item.name} database={name} ctx={ctx} />
        ) : (
          <Collection key={item.name} node={item} database={name} ctx={ctx} />
        ),
      )}
    </Item>
  );
}

function useDebounced(value: string, delay: number) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return settled;
}

interface Props {
  connection: ConnectionSummary;
  userId: string;
  active: ActiveObject | null;
  onOpen: (o: ObjectTarget, section?: ObjectSection) => void;
  onTool: (tool: Tool, target: DatabaseTarget) => void;
  onPage: (target: DatabaseTarget) => void;
  tools: Tool[];
}

export function MongoTree({ connection, userId, active, onOpen, onTool, onPage, tools }: Props) {
  const { t } = useTranslation();
  const scope = `${userId}:${connection.id}`;
  const [stored, setStored] = useStored<Record<string, boolean>>(`mongo-tree:${scope}`, {});
  const [showSystem, setShowSystem] = useStored(`mongo-system:${scope}`, false);
  const [typed, setTyped] = useState('');
  const filter = useDebounced(typed.trim(), 300);
  // Pendant un filtre tout est déplié ; les replis faits alors ne sont pas mémorisés.
  const [folded, setFolded] = useState<Record<string, boolean>>({});
  useEffect(() => setFolded({}), [filter]);

  const databases = useQuery({
    queryKey: ['tree', connection.id, 'databases'],
    queryFn: () => api<string[]>(`/connections/${connection.id}/databases`),
  });
  const names = databases.data ?? [];
  // Il faut le contenu d'une base pour savoir si le filtre la garde.
  const contents = useQueries({
    queries: names.map((name) => ({ ...collectionsQuery(connection.id, name), enabled: !!filter && !matches(name, filter) })),
  });
  const visible = names.filter((name, i) => {
    if (!filter || matches(name, filter)) return true;
    const list = contents[i]?.data;
    return !!list && filterTree(build(list, showSystem), filter).length > 0;
  });
  const searching = !!filter && contents.some((q) => q.isFetching);

  const key = (path: string[]) => JSON.stringify(path);
  const expansion: Expansion = {
    isOpen: (path, byDefault) => (filter ? (folded[key(path)] ?? true) : (stored[key(path)] ?? byDefault)),
    toggle(path, byDefault) {
      const next = !this.isOpen(path, byDefault);
      if (filter) setFolded((current) => ({ ...current, [key(path)]: next }));
      else setStored((current) => ({ ...current, [key(path)]: next }));
    },
    open: (paths) => setStored((current) => ({ ...current, ...Object.fromEntries(paths.map((p) => [key(p), true])) })),
  };
  // La base de l'élément devenu actif s'ouvre même si elle avait été repliée.
  const here = active?.connectionId === connection.id ? active : null;
  useEffect(() => {
    if (here) expansion.open([[here.database]]);
  }, [here?.database, here?.name]);
  const ctx: Context = { connection, onOpen, onPage, active: here, expansion };

  return (
    <>
      <li className="tree-tools">
        <input type="search" value={typed} placeholder={t('mongo.filter')} aria-label={`${t('mongo.filter')} ${connection.name}`} onChange={(e) => setTyped(e.target.value)} />
        {databases.data && <small>{t('mongo.databaseCount', { count: names.length })}</small>}
        <label className="check">
          <input type="checkbox" checked={showSystem} onChange={(e) => setShowSystem(e.target.checked)} />
          <small>{t('mongo.showSystem')}</small>
        </label>
      </li>
      {databases.isPending && <li className="muted">{t('common.loading')}</li>}
      {databases.error && <li><ErrorMessage error={databases.error} /></li>}
      {searching && <li className="muted">{t('mongo.searching')}</li>}
      {!!filter && !searching && databases.data && !visible.length && <li className="muted">{t('mongo.noMatch')}</li>}
      {contents.find((q) => q.error) && <li><ErrorMessage error={contents.find((q) => q.error)!.error} /></li>}
      {visible.map((name) => (
        <Database
          key={name}
          name={name}
          filter={filter}
          showSystem={showSystem}
          ctx={ctx}
          actions={tools.map((tool) => (
            <button
              key={tool}
              className="node-action"
              title={t(`tools.${tool}`)}
              aria-label={`${t(`tools.${tool}`)} ${name}`}
              onClick={() => onTool(tool, { connectionId: connection.id, connectionName: connection.name, engine: connection.engine, database: name })}
            >
              <Icon name={tool} />
            </button>
          ))}
        />
      ))}
    </>
  );
}
