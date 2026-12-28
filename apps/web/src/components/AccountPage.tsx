import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../api';
import { ErrorMessage, Field } from './ui';

export function AccountPage() {
  const { t } = useTranslation();
  const change = useMutation({ mutationFn: (body: object) => api('/me/password', 'POST', body) });
  return (
    <form
      className="card"
      onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget;
        change.mutate(Object.fromEntries(new FormData(form)), { onSuccess: () => form.reset() });
      }}
    >
      <h3>{t('account.title')}</h3>
      <Field label={t('account.current')}><input name="current" type="password" required autoComplete="current-password" /></Field>
      <Field label={t('account.next')} help={t('setup.passwordHelp')}><input name="next" type="password" minLength={10} required autoComplete="new-password" /></Field>
      {change.isSuccess && <p className="success">{t('common.saved')}</p>}
      <ErrorMessage error={change.error} />
      <button className="primary">{t('common.save')}</button>
    </form>
  );
}
