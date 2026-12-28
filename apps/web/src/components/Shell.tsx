import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { ConnectionSummary, User } from '@ologicdb/shared';
import { api } from '../api';
import { signOut } from '../session';
import { AccountPage } from './AccountPage';
import { AuditPage } from './AuditPage';
import { ConnectionsPage } from './ConnectionsPage';
import { ObjectPage } from './ObjectPage';
import { Preferences } from './Preferences';
import { Tree, type ObjectTarget } from './Tree';
import { ErrorMessage } from './ui';
import { UsersPage } from './UsersPage';

type Page = 'home' | 'connections' | 'users' | 'audit' | 'account';

const key = (o: ObjectTarget) => JSON.stringify([o.connectionId, o.database, o.schema, o.name]);

const clampWidth = (w: number) => Math.min(Math.max(w, 180), Math.round(window.innerWidth * 0.6));

export function Shell({ user }: { user: User }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [active, setActive] = useState<string>('home');
  const [objects, setObjects] = useState<ObjectTarget[]>([]);
  const [width, setWidth] = useState(() => clampWidth(Number(localStorage.getItem('sidebar')) || 320));
  const connections = useQuery({ queryKey: ['connections'], queryFn: () => api<ConnectionSummary[]>('/connections') });

  const logout = useMutation({
    mutationFn: () => api('/auth/logout', 'POST'),
    onSuccess: () => signOut(client),
  });

  const open = (target: ObjectTarget) => {
    if (!objects.some((o) => key(o) === key(target))) setObjects([...objects, target]);
    setActive(key(target));
  };
  const close = (id: string) => {
    setObjects(objects.filter((o) => key(o) !== id));
    if (active === id) setActive('home');
  };

  const resize = (next: number) => {
    const value = clampWidth(next);
    setWidth(value);
    localStorage.setItem('sidebar', String(value));
  };
  const drag = (e: PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(window.innerWidth - e.clientX);
  };
  const nudge = (e: KeyboardEvent) => {
    if (e.key === 'ArrowLeft') resize(width + 20);
    if (e.key === 'ArrowRight') resize(width - 20);
  };

  const pages: Page[] = user.role === 'admin' ? ['home', 'connections', 'users', 'audit', 'account'] : ['home', 'account'];
  // Une connexion supprimée ne doit plus garder d'onglet ouvert.
  const visible = objects.filter((o) => connections.data?.some((c) => c.id === o.connectionId));

  return (
    <div className="shell">
      <header>
        <strong>OlogicDB</strong>
        <nav>
          {pages.map((p) => (
            <button key={p} aria-current={active === p ? 'page' : undefined} onClick={() => setActive(p)}>{t(`nav.${p}`)}</button>
          ))}
        </nav>
        <Preferences onChange={(p) => void api('/me/preferences', 'PATCH', p).catch(() => {})} />
        <span className="muted">{user.username}</span>
        <button onClick={() => logout.mutate()}>{t('header.logout')}</button>
      </header>
      <div className="body" style={{ gridTemplateColumns: `minmax(0, 1fr) 5px ${width}px` }}>
        <main>
          {visible.length > 0 && (
            <div className="tabs">
              {visible.map((o) => (
                <span key={key(o)} className={active === key(o) ? 'tab active' : 'tab'}>
                  <button onClick={() => setActive(key(o))}>{o.name}</button>
                  <button aria-label={`${t('common.close')} ${o.name}`} onClick={() => close(key(o))}>×</button>
                </span>
              ))}
            </div>
          )}
          <div className="page" hidden={!pages.includes(active as Page)}>
            {active === 'home' && (
              <>
                <h2>{t('home.welcome', { name: user.username })}</h2>
                <p>
                  {connections.data?.length === 0
                    ? t(user.role === 'admin' ? 'home.noConnectionAdmin' : 'home.noConnection')
                    : t('home.help')}
                </p>
              </>
            )}
            {active === 'connections' && <ConnectionsPage />}
            {active === 'users' && <UsersPage me={user} />}
            {active === 'audit' && <AuditPage />}
            {active === 'account' && <AccountPage />}
          </div>
          {/* Les onglets restent montés pour conserver filtres, tri et page en changeant d'onglet. */}
          {visible.map((o) => (
            <div key={key(o)} className="page object" hidden={active !== key(o)}>
              <ObjectPage target={o} canWrite={user.role !== 'reader'} />
            </div>
          ))}
        </main>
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
        <aside>
          <div className="aside-title">
            <strong>{t('nav.explorer')}</strong>
            <button title={t('common.refresh')} aria-label={t('common.refresh')} onClick={() => void client.resetQueries({ queryKey: ['tree'] })}>⟳</button>
          </div>
          <ErrorMessage error={connections.error} />
          <Tree connections={connections.data ?? []} onOpen={open} />
        </aside>
      </div>
    </div>
  );
}
