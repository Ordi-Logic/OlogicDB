import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DEFAULT_ROLES, OIDC_CALLBACK_PATH, type AuthSettingsView } from '@ologicdb/shared/model';
import { api } from '../api';
import { ProNotice } from './ProNotice';
import { useFeature } from '../license';
import { ErrorMessage, Field } from './ui';

type Provider = 'ldap' | 'oidc';
type Draft = AuthSettingsView & { ldap: { bindPassword?: string }; oidc: { clientSecret?: string } };
type TestResult = { found?: { dn: string; groups: string[] } | null; issuer?: string };

export function AuthSettingsPage() {
  const query = useQuery({ queryKey: ['auth-settings'], queryFn: () => api<AuthSettingsView>('/auth-settings'), staleTime: Infinity });
  const { t } = useTranslation();
  if (query.isPending) return <p>{t('common.loading')}</p>;
  if (query.error) return <ErrorMessage error={query.error} />;
  return <SettingsForm initial={query.data} />;
}

function SettingsForm({ initial }: { initial: AuthSettingsView }) {
  const { t } = useTranslation();
  const licensed = useFeature('external-auth');
  const client = useQueryClient();
  const [draft, setDraft] = useState<Draft>(() => ({
    ...initial,
    oidc: { ...initial.oidc, publicUrl: initial.oidc.publicUrl || window.location.origin },
  }));
  const [testUser, setTestUser] = useState('');

  const save = useMutation({
    mutationFn: () => api<AuthSettingsView>('/auth-settings', 'PUT', draft),
    onSuccess: (data) => {
      client.setQueryData(['auth-settings'], data);
      // Les champs secrets redeviennent vides : « conserver ».
      setDraft(data);
    },
  });
  const test = useMutation({
    mutationFn: (provider: Provider) => api<TestResult>('/auth-settings/test', 'POST', { provider, username: testUser, settings: draft }),
  });

  const patch = <P extends Provider>(provider: P, value: Partial<Draft[P]>) => {
    setDraft((d) => ({ ...d, [provider]: { ...d[provider], ...value } }));
    save.reset();
    test.reset();
  };

  function text({ provider, name, label, help, placeholder }: { provider: Provider; name: string; label: string; help?: string; placeholder?: string }) {
    const values = draft[provider] as unknown as Record<string, string>;
    return (
      <Field label={label} help={help}>
        <input value={values[name]} placeholder={placeholder} spellCheck={false} onChange={(e) => patch(provider, { [name]: e.target.value } as never)} />
      </Field>
    );
  }
  const check = (provider: Provider, name: 'enabled' | 'startTls' | 'tlsVerify', label: string) => (
    <label className="check">
      <input
        type="checkbox"
        checked={(draft[provider] as unknown as Record<string, boolean>)[name]}
        onChange={(e) => patch(provider, { [name]: e.target.checked } as never)}
      />
      {label}
    </label>
  );
  const secret = (provider: Provider, name: 'bindPassword' | 'clientSecret', stored: boolean, label: string) => (
    <Field label={label} help={stored ? t('auth.keepSecret') : undefined}>
      <input
        type="password"
        autoComplete="new-password"
        value={(draft[provider] as unknown as Record<string, string | undefined>)[name] ?? ''}
        onChange={(e) => patch(provider, { [name]: e.target.value || undefined } as never)}
      />
    </Field>
  );
  const roles = (provider: Provider) => (
    <>
      <p className="muted">{t('auth.rolesHelp')}</p>
      {text({ provider, name: 'adminGroup', label: t('auth.adminGroup') })}
      {text({ provider, name: 'editorGroup', label: t('auth.editorGroup') })}
      {text({ provider, name: 'readerGroup', label: t('auth.readerGroup') })}
      <Field label={t('auth.defaultRole')}>
        <select value={draft[provider].defaultRole} onChange={(e) => patch(provider, { defaultRole: e.target.value as 'none' })}>
          {DEFAULT_ROLES.map((r) => <option key={r} value={r}>{t(r === 'none' ? 'auth.noAccess' : `roles.${r}`)}</option>)}
        </select>
      </Field>
    </>
  );
  const testResult = (provider: Provider) =>
    test.variables === provider && (
      <>
        <ErrorMessage error={test.error} />
        {test.data && (
          <p className="success" role="status">
            {test.data.issuer
              ? t('auth.issuerOk', { issuer: test.data.issuer })
              : test.data.found === undefined || (test.data.found === null && !testUser)
                ? t('auth.directoryOk')
                : test.data.found
                  ? t('auth.userFound', { dn: test.data.found.dn, groups: test.data.found.groups.join(' ; ') || '—' })
                  : t('auth.userNotFound')}
          </p>
        )}
      </>
    );

  const { ldap, oidc } = draft;
  return (
    <form
      className="auth-settings"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      {!licensed && <ProNotice />}
      <p className="muted">{t('auth.help')}</p>

      <fieldset>
        <legend>{t('auth.ldap')}</legend>
        {check('ldap', 'enabled', t('auth.enableLdap'))}
        {ldap.enabled && (
          <>
            {text({ provider: 'ldap', name: 'url', label: t('auth.url'), placeholder: 'ldaps://annuaire.example.org' })}
            {check('ldap', 'startTls', t('auth.startTls'))}
            {check('ldap', 'tlsVerify', t('connections.tlsVerify'))}
            {text({ provider: 'ldap', name: 'bindDn', label: t('auth.bindDn'), help: t('auth.bindDnHelp') })}
            {secret('ldap', 'bindPassword', ldap.hasBindPassword, t('auth.bindPassword'))}
            {text({ provider: 'ldap', name: 'baseDn', label: t('auth.baseDn'), placeholder: 'ou=people,dc=example,dc=org' })}
            {text({ provider: 'ldap', name: 'userFilter', label: t('auth.userFilter'), help: t('auth.userFilterHelp', { placeholder: '{{username}}' }) })}
            {text({ provider: 'ldap', name: 'groupBaseDn', label: t('auth.groupBaseDn'), help: t('auth.groupBaseDnHelp') })}
            {text({ provider: 'ldap', name: 'groupFilter', label: t('auth.groupFilter') })}
            {roles('ldap')}
            <div className="actions">
              <input aria-label={t('auth.testUser')} placeholder={t('auth.testUser')} value={testUser} onChange={(e) => setTestUser(e.target.value)} />
              <button type="button" disabled={test.isPending} onClick={() => test.mutate('ldap')}>{t('auth.testLdap')}</button>
            </div>
            {testResult('ldap')}
          </>
        )}
      </fieldset>

      <fieldset>
        <legend>{t('auth.oidc')}</legend>
        {check('oidc', 'enabled', t('auth.enableOidc'))}
        {oidc.enabled && (
          <>
            {text({ provider: 'oidc', name: 'label', label: t('auth.label') })}
            {text({ provider: 'oidc', name: 'issuer', label: t('auth.issuer'), placeholder: 'https://sso.example.org/realms/entreprise' })}
            {oidc.issuer.startsWith('http:') && <p className="error">{t('auth.insecureIssuer')}</p>}
            {text({ provider: 'oidc', name: 'clientId', label: t('auth.clientId') })}
            {secret('oidc', 'clientSecret', oidc.hasClientSecret, t('auth.clientSecret'))}
            {text({ provider: 'oidc', name: 'publicUrl', label: t('auth.publicUrl'), help: t('auth.callback', { url: oidc.publicUrl.replace(/\/+$/, '') + OIDC_CALLBACK_PATH }) })}
            {text({ provider: 'oidc', name: 'scopes', label: t('auth.scopes') })}
            {text({ provider: 'oidc', name: 'groupsClaim', label: t('auth.groupsClaim') })}
            {roles('oidc')}
            <div className="actions">
              <button type="button" disabled={test.isPending} onClick={() => test.mutate('oidc')}>{t('auth.testOidc')}</button>
            </div>
            {testResult('oidc')}
          </>
        )}
      </fieldset>

      <ErrorMessage error={save.error} />
      {save.isSuccess && <p className="success" role="status">{t('common.saved')}</p>}
      <div><button className="primary" disabled={save.isPending}>{t('common.save')}</button></div>
    </form>
  );
}
