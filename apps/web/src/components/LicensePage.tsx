import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { LicenseView } from '@ologicdb/shared/model';
import { api } from '../api';
import { ErrorMessage, Field } from './ui';

export function LicensePage() {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const query = useQuery({ queryKey: ['license'], queryFn: () => api<LicenseView>('/license'), staleTime: 0 });
  const [key, setKey] = useState('');

  const apply = async (data: LicenseView) => {
    client.setQueryData(['license'], data);
    setKey('');
    // Les fonctions Pro apparaissent ou disparaissent aussitôt.
    await Promise.all(['status', 'connections', 'audit'].map((k) => client.invalidateQueries({ queryKey: [k] })));
  };
  const activate = useMutation({ mutationFn: () => api<LicenseView>('/license', 'PUT', { key }), onSuccess: apply });
  const remove = useMutation({ mutationFn: () => api<LicenseView>('/license', 'DELETE'), onSuccess: apply });
  const send = useMutation({ mutationFn: () => api<LicenseView>('/license/checkin', 'POST'), onSuccess: apply });

  if (query.isPending) return <p>{t('common.loading')}</p>;
  if (query.error) return <ErrorMessage error={query.error} />;
  const license = query.data;
  const date = (value: string | number) => new Date(value).toLocaleDateString(i18n.language, { timeZone: 'UTC' });
  const rows: [string, string | null][] = [
    ['edition', license.edition === 'pro' ? 'Pro' : 'Community'],
    ['state', t(`license.states.${license.state}`)],
    ['licensedTo', license.licensedTo],
    ['expiresAt', license.expiresAt && date(license.expiresAt)],
    ['supportUntil', license.supportUntil && date(license.supportUntil)],
    ['releaseDate', date(license.releaseDate)],
    ['instanceId', license.instanceId],
  ];
  const { last } = license.checkin;

  return (
    <form
      className="auth-settings"
      onSubmit={(e) => {
        e.preventDefault();
        activate.mutate();
      }}
    >
      <dl className="license-details">
        {rows.map(([name, value]) => value && (
          <div key={name}>
            <dt>{t(`license.${name}`)}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <p className="muted">{t('license.help')}</p>
      <Field label={t('license.key')}>
        <textarea value={key} rows={4} spellCheck={false} required onChange={(e) => setKey(e.target.value)} />
      </Field>
      <div className="actions">
        <button className="primary" disabled={activate.isPending}>{t('license.activate')}</button>
        {license.state !== 'community' && (
          <button type="button" onClick={() => window.confirm(t('license.confirmRemove')) && remove.mutate()}>{t('license.remove')}</button>
        )}
      </div>
      <ErrorMessage error={activate.error ?? remove.error ?? send.error} />

      <h3>{t('license.online')}</h3>
      <p className="muted">{t(license.checkin.enabled ? 'license.sent' : 'license.disabled')}</p>
      {license.checkin.enabled && (
        <>
          {last && <p>{t('license.lastSent', { date: new Date(last.at).toLocaleString(i18n.language), result: last.result })}</p>}
          <div className="actions">
            <button type="button" disabled={send.isPending} onClick={() => send.mutate()}>{t('license.send')}</button>
          </div>
        </>
      )}
    </form>
  );
}
