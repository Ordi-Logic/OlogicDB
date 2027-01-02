import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { AdminOp, ConnectionSummary, User } from '@ologicdb/shared';
import { api } from '../api';
import { useStored } from '../useStored';
import { signOut } from '../session';
import { AccountPage } from './AccountPage';
import { AdminTab } from './AdminTab';
import { AiSettingsPage } from './AiSettingsPage';
import { AuditPage } from './AuditPage';
import { AuthSettingsPage } from './AuthSettingsPage';
import { Brand } from './Brand';
import { BuilderTab } from './BuilderTab';
import { ConnectionsPage } from './ConnectionsPage';
import { Icon } from './Icon';
import { DatabasePage } from './mongo/DatabasePage';
import { ServerPage } from './mongo/ServerPage';
import { ObjectPage } from './ObjectPage';
import { Preferences } from './Preferences';
import { QueryTab } from './QueryTab';
import { ReportsPage } from './reports/ReportsPage';
import { DatabasePage as SqlDatabasePage } from './sql/DatabasePage';
import { ServerPage as SqlServerPage } from './sql/ServerPage';
import { CompareTab } from './sql/CompareTab';
import { DiagramTab } from './sql/DiagramTab';
import { LicensePage } from './LicensePage';
import { ProNotice } from './ProNotice';
import { useFeature } from '../license';
import { tools, Tree, type DatabaseTarget, type ObjectSection, type ObjectTarget, type Tool } from './Tree';
import { ErrorMessage } from './ui';
import { UsersPage } from './UsersPage';

type Page = 'home' | 'reports' | 'connections' | 'users' | 'authentication' | 'assistant' | 'audit' | 'license' | 'account';

type Tab = { id: string; title: string; connectionId: string } & (
  | { kind: 'object'; target: ObjectTarget; section: ObjectSection }
  | { kind: 'query'; target: DatabaseTarget; initial?: string }
  | { kind: 'builder'; target: DatabaseTarget }
  | { kind: 'diagram'; target: DatabaseTarget }
  | { kind: 'compare'; target: DatabaseTarget }
  | { kind: 'admin'; target: DatabaseTarget }
  | { kind: 'server'; target: DatabaseTarget }
  | { kind: 'database'; target: DatabaseTarget }
);

const clampWidth = (w: number) => Math.min(Math.max(w, 220), Math.round(window.innerWidth * 0.6));

export function Shell({ user }: { user: User }) {
  const { t } = useTranslation();
  const schemaTools = useFeature('schema-tools');
  const client = useQueryClient();
  const [active, setActive] = useState<string>('home');
  // Une fois ouverte, la page des rapports reste montée : un rapport en cours n'est pas perdu.
  const [reportsSeen, setReportsSeen] = useState(false);
  if (active === 'reports' && !reportsSeen) setReportsSeen(true);
  const [tabs, setTabs] = useState<Tab[]>([]);
  const sequence = useRef(0);
  const [width, setWidth] = useState(() => clampWidth(Number(localStorage.getItem('sidebar')) || 280));
  const [collapsed, setCollapsed] = useStored('sidebar-collapsed', false);
  // Une seule section ouverte à la fois : replier l'une déplie l'autre.
  const [panel, setPanel] = useStored<'menu' | 'explorer'>('sidebar-panel', 'explorer');
  const connections = useQuery({ queryKey: ['connections'], queryFn: () => api<ConnectionSummary[]>('/connections') });

  // Une connexion désactivée n'apparaît plus, même chez l'administrateur.
  const usable = (connections.data ?? []).filter((c) => !c.disabled);

  const logout = useMutation({
    mutationFn: () => api('/auth/logout', 'POST'),
    onSuccess: () => signOut(client),
  });

  const show = (tab: Tab) => {
    setTabs((current) => (current.some((x) => x.id === tab.id) ? current : [...current, tab]));
    setActive(tab.id);
  };
  /** Sans section, un onglet déjà ouvert reste comme on l'a laissé. */
  const openObject = (target: ObjectTarget, section?: ObjectSection) => {
    const id = JSON.stringify([target.connectionId, target.database, target.schema, target.name, !!target.bucket]);
    const title = target.bucket ? target.name.slice(0, -6) : target.name;
    show({ kind: 'object', target, section: section ?? (target.bucket ? 'files' : 'data'), title, connectionId: target.connectionId, id });
    if (section) setSection(id, section);
  };
  const openPage = (target: DatabaseTarget) =>
    show({
      kind: target.database ? 'database' : 'server', target, connectionId: target.connectionId,
      title: target.database || target.connectionName,
      id: JSON.stringify(['page', target.connectionId, target.database]),
    });
  const setSection = (id: string, section: ObjectSection) =>
    setTabs((current) => current.map((x) => (x.id === id && x.kind === 'object' ? { ...x, section } : x)));
  /** Avec `initial`, un nouvel onglet à chaque fois ; sinon l'onglet existant de la base est repris. */
  const openTool = (kind: Tool, target: DatabaseTarget, initial?: string) =>
    show({
      kind, target, initial, connectionId: target.connectionId,
      title: `${t(`tools.${kind}`)} · ${target.database}`,
      id: JSON.stringify([kind, target.connectionId, target.database, initial === undefined ? 0 : ++sequence.current]),
    });
  const close = (id: string) => {
    setTabs(tabs.filter((x) => x.id !== id));
    if (active === id) setActive('home');
  };

  /** Après un changement de structure : relire, et fermer les onglets d'objets disparus. */
  const changed = (connectionId: string, database: string, op: AdminOp) => {
    const gone = (tab: Tab) => {
      if (tab.connectionId !== connectionId) return false;
      if (op.kind === 'dropDatabase') return tab.target.database === op.name;
      if (op.kind !== 'dropTable' && op.kind !== 'dropView' && op.kind !== 'renameTable') return false;
      return tab.kind === 'object' && tab.target.database === database && tab.target.schema === op.schema && tab.target.name === op.name;
    };
    const closed = tabs.filter(gone).map((x) => x.id);
    setTabs((current) => current.filter((x) => !closed.includes(x.id)));
    if (closed.includes(active)) setActive('home');
    // L'objet disparu ne doit pas être relu par l'onglet qui se ferme ou le nœud qui disparaît.
    if (op.kind === 'dropTable' || op.kind === 'dropView' || op.kind === 'renameTable') {
      client.removeQueries({ queryKey: ['tree', connectionId, 'describe', database, op.schema, op.name] });
      client.removeQueries({ queryKey: ['data', connectionId, database, op.schema, op.name] });
    }
    if (op.kind === 'dropDatabase') {
      client.removeQueries({ predicate: ({ queryKey: k }) => k[1] === connectionId && (k[0] === 'data' ? k[2] : k[3]) === op.name });
    }
    // Invalider et non réinitialiser : l'arbre reste déplié pendant la relecture.
    for (const key of ['tree', 'data']) void client.invalidateQueries({ queryKey: [key, connectionId] });
  };

  const resize = (next: number) => {
    const value = clampWidth(next);
    setWidth(value);
    localStorage.setItem('sidebar', String(value));
  };
  const drag = (e: PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(e.clientX);
  };
  const nudge = (e: KeyboardEvent) => {
    if (e.key === 'ArrowLeft') resize(width - 20);
    if (e.key === 'ArrowRight') resize(width + 20);
  };

  // Le mot de passe d'un compte externe se gère dans l'annuaire ou chez le fournisseur.
  const own: Page[] = user.source === 'local' ? ['account'] : [];
  const pages: Page[] = user.role === 'admin' ? ['home', 'reports', 'connections', 'users', 'authentication', 'assistant', 'audit', 'license', ...own] : ['home', 'reports', ...own];
  // Une connexion supprimée ou désactivée ne doit plus garder d'onglet ouvert.
  const visible = tabs.filter((x) => usable.some((c) => c.id === x.connectionId));
  const current = visible.find((x) => x.id === active);
  const activeObject =
    current?.kind === 'object'
      ? { connectionId: current.connectionId, database: current.target.database, name: current.target.name, section: current.section, bucket: 'bucket' in current.target && !!current.target.bucket }
      : current?.kind === 'database'
        ? { connectionId: current.connectionId, database: current.target.database, name: '', section: 'data' as const }
        : null;
  // Des onglets de plusieurs bases se distinguent par leur nom.
  const severalDatabases = new Set(visible.filter((x) => x.kind === 'object').map((x) => JSON.stringify([x.connectionId, x.target.database]))).size > 1;
  const tabTitle = (tab: Tab) => (tab.kind === 'object' && severalDatabases ? `${tab.title} · ${tab.target.database}` : tab.title);
  const canQuery = (id: string) => !!connections.data?.find((c) => c.id === id)?.canQuery;
  const toolsFor = (target: DatabaseTarget) => tools(target.engine, canQuery(target.connectionId), user.role !== 'reader');

  return (
    <div className="shell" style={{ gridTemplateColumns: collapsed ? '48px 0 minmax(0, 1fr)' : `${width}px 5px minmax(0, 1fr)` }}>
      <aside className={collapsed ? 'collapsed' : undefined}>
        <div className="aside-header">
          <Brand />
          <button
            className="icon-button collapse"
            aria-expanded={!collapsed}
            title={t(collapsed ? 'nav.showPanel' : 'nav.hidePanel')}
            aria-label={t(collapsed ? 'nav.showPanel' : 'nav.hidePanel')}
            onClick={() => setCollapsed(!collapsed)}
          >
            <Icon name="panel" />
          </button>
        </div>
        <section className="menu">
          <div className="aside-title">
            <button aria-expanded={panel === 'menu'} onClick={() => setPanel(panel === 'menu' ? 'explorer' : 'menu')}>
              <Icon name={panel === 'menu' ? 'chevronDown' : 'chevronRight'} />
              {t('nav.menu')}
            </button>
          </div>
          {/* Panneau replié : les pages restent accessibles par leur icône. */}
          <nav hidden={!collapsed && panel !== 'menu'}>
            {pages.map((p) => (
              <button key={p} aria-current={active === p ? 'page' : undefined} title={collapsed ? t(`nav.${p}`) : undefined} aria-label={t(`nav.${p}`)} onClick={() => setActive(p)}>
                <Icon name={p} />
                <span>{t(`nav.${p}`)}</span>
              </button>
            ))}
            {collapsed && (
              <button
                title={t('nav.explorer')}
                aria-label={t('nav.explorer')}
                onClick={() => {
                  setCollapsed(false);
                  setPanel('explorer');
                }}
              >
                <Icon name="database" />
              </button>
            )}
          </nav>
        </section>
        <section className={panel === 'explorer' ? 'explorer open' : 'explorer'}>
          <div className="aside-title">
            <button aria-expanded={panel === 'explorer'} onClick={() => setPanel(panel === 'explorer' ? 'menu' : 'explorer')}>
              <Icon name={panel === 'explorer' ? 'chevronDown' : 'chevronRight'} />
              {t('nav.explorer')}
            </button>
            {panel === 'explorer' && (
              <button className="icon-button" title={t('common.refresh')} aria-label={t('common.refresh')} onClick={() => void client.resetQueries({ queryKey: ['tree'] })}>
                <Icon name="refresh" />
              </button>
            )}
          </div>
          {/* L'arbre reste monté pour garder son dépliage et son filtre. */}
          <div hidden={panel !== 'explorer'}>
            <ErrorMessage error={connections.error} />
            <Tree connections={usable} userId={user.id} active={activeObject} onOpen={openObject} onTool={openTool} onPage={openPage} canWrite={user.role !== 'reader'} />
          </div>
        </section>
        <footer>
          <Preferences onChange={(p) => void api('/me/preferences', 'PATCH', p).catch(() => {})} />
          <div className="account">
            <span className="avatar" aria-hidden="true">{user.username.charAt(0).toUpperCase()}</span>
            <span className="username">{user.username}</span>
            <button className="icon-button" title={t('header.logout')} aria-label={t('header.logout')} onClick={() => logout.mutate()}>
              <Icon name="logout" />
            </button>
          </div>
        </footer>
      </aside>
      <div
        className="resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label={t('nav.resize')}
        aria-valuenow={width}
        tabIndex={0}
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={drag}
        onKeyDown={nudge}
      />
      <main>
        {visible.length > 0 && (
          <div className="tabs">
            {visible.map((tab) => (
              <span
                key={tab.id}
                className={active === tab.id ? 'tab active' : 'tab'}
                // Clic du milieu : fermer, sans le défilement automatique du navigateur.
                onMouseDown={(e) => e.button === 1 && e.preventDefault()}
                onAuxClick={(e) => e.button === 1 && close(tab.id)}
              >
                <button onClick={() => setActive(tab.id)}>{tabTitle(tab)}</button>
                <button aria-label={`${t('common.close')} ${tabTitle(tab)}`} onClick={() => close(tab.id)}><Icon name="close" /></button>
              </span>
            ))}
          </div>
        )}
        <div className="page" hidden={!pages.includes(active as Page) || active === 'reports'}>
          {active === 'home' && (
            <>
              <h2>{t('home.welcome', { name: user.username })}</h2>
              <p>
                {connections.data && !usable.length
                  ? t(user.role === 'admin' ? 'home.noConnectionAdmin' : 'home.noConnection')
                  : t('home.help')}
              </p>
            </>
          )}
          {active === 'connections' && <ConnectionsPage />}
          {active === 'users' && <UsersPage me={user} />}
          {active === 'authentication' && <AuthSettingsPage />}
          {active === 'assistant' && <AiSettingsPage />}
          {active === 'audit' && <AuditPage />}
          {active === 'license' && <LicensePage />}
          {active === 'account' && <AccountPage />}
        </div>
        {reportsSeen && (
          <div className="page reports-page" hidden={active !== 'reports'}>
            <ReportsPage connections={usable} />
          </div>
        )}
        {/* Les onglets restent montés pour conserver filtres, tri et page en changeant d'onglet. */}
        {visible.map((tab) => (
          <div key={tab.id} className="page object" hidden={active !== tab.id}>
            {tab.kind === 'object' && (
              <ObjectPage target={tab.target} userId={user.id} section={tab.section} onSection={(section) => setSection(tab.id, section)} onOpen={openObject} canWrite={user.role !== 'reader'} onChanged={(op) => changed(tab.connectionId, tab.target.database, op)} />
            )}
            {tab.kind === 'server' && tab.target.engine !== 'mongodb' && (
              <SqlServerPage
                target={tab.target}
                isAdmin={user.role === 'admin'}
                onOpen={(database) => openPage({ ...tab.target, database })}
                onChanged={(database, op) => changed(tab.connectionId, database, op)}
              />
            )}
            {tab.kind === 'server' && tab.target.engine === 'mongodb' && (
              <ServerPage
                target={tab.target}
                isAdmin={user.role === 'admin'}
                visible={active === tab.id}
                onConsole={() => openTool('query', { ...tab.target, database: 'admin' }, '{"command": {"ping": 1}}')}
                onOpen={(database) => openPage({ ...tab.target, database })}
                onChanged={(database, op) => changed(tab.connectionId, database, op)}
              />
            )}
            {tab.kind === 'database' && tab.target.engine !== 'mongodb' && (
              <SqlDatabasePage
                target={tab.target}
                tools={toolsFor(tab.target)}
                canWrite={user.role !== 'reader'}
                isAdmin={user.role === 'admin'}
                onTool={(tool) => openTool(tool, tab.target)}
                onOpen={openObject}
                onChanged={(op) => changed(tab.connectionId, tab.target.database, op)}
              />
            )}
            {tab.kind === 'database' && tab.target.engine === 'mongodb' && (
              <DatabasePage
                target={tab.target}
                userId={user.id}
                canWrite={user.role !== 'reader'}
                isAdmin={user.role === 'admin'}
                onOpen={openObject}
                onChanged={(op) => changed(tab.connectionId, tab.target.database, op)}
              />
            )}
            {tab.kind === 'admin' && (
              <AdminTab target={tab.target} isAdmin={user.role === 'admin'} onChanged={(op) => changed(tab.connectionId, tab.target.database, op)} />
            )}
            {tab.kind === 'query' && (
              <QueryTab target={tab.target} initial={tab.initial} assistant={!!connections.data?.find((c) => c.id === tab.connectionId)?.assistant} />
            )}
            {(tab.kind === 'diagram' || tab.kind === 'compare') && !schemaTools && <ProNotice />}
            {tab.kind === 'diagram' && schemaTools && <DiagramTab target={tab.target} onOpen={openObject} />}
            {tab.kind === 'compare' && schemaTools && (
              <CompareTab target={tab.target} connections={usable} onOpenScript={(target, script) => openTool('query', target, script)} />
            )}
            {tab.kind === 'builder' && (
              <BuilderTab target={tab.target} canQuery={canQuery(tab.connectionId)} onOpenQuery={(text) => openTool('query', tab.target, text)} />
            )}
          </div>
        ))}
      </main>
    </div>
  );
}
