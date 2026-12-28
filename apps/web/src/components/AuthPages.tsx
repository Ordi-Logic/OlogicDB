import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { AuthProviders } from '@ologicdb/shared/model';
import { api, ApiError } from '../api';
import { Brand } from './Brand';
import { Preferences } from './Preferences';
import { ErrorMessage, Field } from './ui';

function AuthCard({ title, onSubmit, children }: { title: string; onSubmit: (data: FormData) => void; children: ReactNode }) {
  return (
    <main className="auth">
      <Brand />
      <form
        className="card"
        onSubmit={(e: FormEvent<HTMLFormElement>) => {
          e.preventDefault();
          onSubmit(new FormData(e.currentTarget));
        }}
      >
        <h1>{title}</h1>
        {children}
      </form>
      <Preferences />
    </main>
  );
}

/** Code d'erreur rapporté par le retour SSO ; retiré de l'adresse pour ne pas réapparaître. */
function takeSsoError(): ApiError | null {
  const code = new URLSearchParams(window.location.search).get('sso_error');
  if (!code || !/^[a-z_]+$/.test(code)) return null;
  window.history.replaceState(null, '', window.location.pathname);
  return new ApiError(code);
}

export function LoginPage() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [ssoError] = useState(takeSsoError);
  const providers = useQuery({ queryKey: ['providers'], queryFn: () => api<AuthProviders>('/auth/providers'), staleTime: 0 });
  const login = useMutation({
    mutationFn: (body: object) => api('/auth/login', 'POST', body),
    onSuccess: () => client.invalidateQueries({ queryKey: ['status'] }),
  });
  return (
    <AuthCard title={t('login.title')} onSubmit={(d) => login.mutate(Object.fromEntries(d))}>
      <Field label={t('login.username')}><input name="username" autoComplete="username" required autoFocus /></Field>
      <Field label={t('login.password')}><input name="password" type="password" autoComplete="current-password" required /></Field>
      {providers.data?.ldap && <small>{t('login.directoryHelp')}</small>}
      <ErrorMessage error={login.error ?? ssoError} />
      <button className="primary" disabled={login.isPending}>{t('login.submit')}</button>
      {providers.data?.oidc && (
        <a className="button" href="/api/auth/oidc/start">{t('login.sso', { provider: providers.data.oidc.label })}</a>
      )}
    </AuthCard>
  );
}

export function SetupPage() {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const [store, setStore] = useState<'sqlite' | 'mongodb'>('sqlite');
  // L'application de bureau transmet le jeton à sa propre fenêtre : inutile de le demander.
  const [given] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get('setup'));
  const setup = useMutation({
    mutationFn: (body: object) => api('/setup', 'POST', body),
    onSuccess: () => client.invalidateQueries({ queryKey: ['status'] }),
  });
  return (
    <AuthCard
      title={t('setup.title')}
      onSubmit={(d) =>
        setup.mutate({
          token: d.get('token'),
          store: store === 'sqlite' ? { type: store } : { type: store, uri: d.get('uri'), database: d.get('database') },
          admin: { username: d.get('username'), password: d.get('password') },
          language: i18n.language,
        })
      }
    >
      {given ? (
        <input type="hidden" name="token" value={given} />
      ) : (
        <Field label={t('setup.token')} help={t('setup.tokenHelp')}><input name="token" required autoFocus autoComplete="off" /></Field>
      )}
      <fieldset>
        <legend>{t('setup.store')}</legend>
        {(['sqlite', 'mongodb'] as const).map((v) => (
          <label key={v} className="check">
            <input type="radio" checked={store === v} onChange={() => setStore(v)} /> {t(`setup.${v}`)}
          </label>
        ))}
        {store === 'mongodb' && (
          <>
            <Field label={t('setup.uri')}><input name="uri" placeholder="mongodb://user:password@host:27017/" required /></Field>
            <Field label={t('setup.mongoDb')}><input name="database" defaultValue="ologicdb" required /></Field>
          </>
        )}
      </fieldset>
      <fieldset>
        <legend>{t('setup.admin')}</legend>
        <Field label={t('login.username')}><input name="username" minLength={3} autoComplete="username" required /></Field>
        <Field label={t('login.password')} help={t('setup.passwordHelp')}>
          <input name="password" type="password" minLength={10} autoComplete="new-password" required />
        </Field>
      </fieldset>
      <ErrorMessage error={setup.error} />
      <button className="primary" disabled={setup.isPending}>{t('setup.submit')}</button>
    </AuthCard>
  );
}
