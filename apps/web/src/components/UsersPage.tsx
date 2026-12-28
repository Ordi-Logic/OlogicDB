import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ROLES, type User } from '@ologicdb/shared/model';
import { api } from '../api';
import { ErrorMessage, Field } from './ui';

export function UsersPage({ me }: { me: User }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [resetting, setResetting] = useState<string | null>(null);
  const list = useQuery({ queryKey: ['users'], queryFn: () => api<User[]>('/users') });
  const change = useMutation({
    mutationFn: ({ url, method, body }: { url: string; method: string; body?: object }) => api(url, method, body),
    onSuccess: () => Promise.all([client.invalidateQueries({ queryKey: ['users'] }), client.invalidateQueries({ queryKey: ['connections'] })]),
  });
  const update = (id: string, body: object) => change.mutate({ url: `/users/${id}`, method: 'PATCH', body });

  return (
    <>
      <ErrorMessage error={list.error ?? change.error} />
      <div className="scroll">
        <table>
          <thead>
            <tr><th>{t('users.username')}</th><th>{t('users.source')}</th><th>{t('users.role')}</th><th>{t('users.active')}</th><th /></tr>
          </thead>
          <tbody>
            {list.data?.map((u) => (
              <tr key={u.id}>
                <td>{u.username}</td>
                <td>{t(`users.sources.${u.source}`)}</td>
                <td>
                  <select aria-label={t('users.role')} value={u.role} disabled={u.id === me.id} onChange={(e) => update(u.id, { role: e.target.value })}>
                    {ROLES.map((r) => <option key={r} value={r}>{t(`roles.${r}`)}</option>)}
                  </select>
                </td>
                <td>
                  <input type="checkbox" aria-label={t('users.active')} checked={!u.disabled} disabled={u.id === me.id} onChange={(e) => update(u.id, { disabled: !e.target.checked })} />
                </td>
                <td className="actions">
                  {u.id !== me.id && (
                    <>
                      {u.source !== 'local' ? null : resetting === u.id ? (
                        <form
                          className="actions"
                          onSubmit={(e) => {
                            e.preventDefault();
                            update(u.id, { password: new FormData(e.currentTarget).get('password') });
                            setResetting(null);
                          }}
                        >
                          <input name="password" type="password" minLength={10} required autoFocus aria-label={t('users.newPassword')} placeholder={t('users.newPassword')} autoComplete="new-password" />
                          <button>{t('common.save')}</button>
                          <button type="button" onClick={() => setResetting(null)}>{t('common.cancel')}</button>
                        </form>
                      ) : (
                        <button onClick={() => setResetting(u.id)}>{t('users.resetPassword')}</button>
                      )}
                      <button
                        className="danger"
                        onClick={() => window.confirm(t('users.confirmDelete', { name: u.username })) && change.mutate({ url: `/users/${u.id}`, method: 'DELETE' })}
                      >
                        {t('common.delete')}
                      </button>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <form
        className="card"
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          change.mutate({ url: '/users', method: 'POST', body: Object.fromEntries(new FormData(form)) }, { onSuccess: () => form.reset() });
        }}
      >
        <h3>{t('users.new')}</h3>
        <Field label={t('users.username')}><input name="username" minLength={3} required autoComplete="off" /></Field>
        <Field label={t('users.password')} help={t('setup.passwordHelp')}><input name="password" type="password" minLength={10} required autoComplete="new-password" /></Field>
        <Field label={t('users.role')}>
          <select name="role" defaultValue="reader">
            {ROLES.map((r) => <option key={r} value={r}>{t(`roles.${r}`)}</option>)}
          </select>
        </Field>
        <button className="primary">{t('users.create')}</button>
      </form>
    </>
  );
}
